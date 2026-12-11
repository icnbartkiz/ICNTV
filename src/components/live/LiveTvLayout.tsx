import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, StyleSheet, Text, View } from 'react-native';

import { CHANNEL_ROW_HEIGHT, ChannelRow } from './ChannelRow';
import { useCategoryLockMenu } from '@/components/CategoryLockMenu';
import { Focusable } from '@/components/Focusable';
import { EmptyView, ErrorView, LoadingView } from '@/components/StateViews';
import { TextField } from '@/components/TextField';
import { VideoPlayer, type LiveChannelNav } from '@/components/VideoPlayer';
import { EpgDetails } from '@/components/epg/EpgViews';
import { useActiveProfile } from '@/context/ProfileContext';
import { useSchedule } from '@/hooks/useEpg';
import { useNow } from '@/hooks/useNow';
import { useParentalControl } from '@/hooks/useParentalControl';
import { LockedCategoryView } from '@/components/LockedCategoryView';
import { usePinPrompt } from '@/hooks/usePinPrompt';
import { useStreamPlayer } from '@/hooks/useStreamPlayer';
import { getCategories, getCategoryItems, resolveLibraryItems } from '@/services/catalog';
import { findCurrent } from '@/services/epg/epgService';
import { normalizeChannelName } from '@/services/epg/xmltvParser';
import { applyLiveFormat, canUseExternalPlayer, openInExternalPlayer } from '@/services/playback';
import { useDeviceSettings } from '@/storage/deviceSettings';
import { addToHistory, listFavorites, toggleFavorite } from '@/storage/libraryRepository';
import { colors } from '@/theme';
import { LIST_PERFORMANCE } from '@/utils/listPerformance';
import type { CatalogItem, Category, LibraryItem, Playlist } from '@/types/models';

const FAVORITES_ID = '__favorites__';
const CATEGORY_ROW_HEIGHT = 56;

/**
 * Live TV façon TiviMate pour Android TV :
 * catégories | chaînes (recherche + favoris) | aperçu vidéo + EPG.
 * OK sur une chaîne = aperçu ; OK sur la chaîne déjà en aperçu = plein écran.
 * Appui long sur une chaîne = ajouter / retirer des favoris.
 * Appui long sur une catégorie = menu code PIN (verrouiller, retirer, modifier).
 * Lecteur externe choisi dans les Paramètres : OK ouvre directement VLC / MX Player…
 */
export function LiveTvLayout({ playlist }: { playlist: Playlist }) {
  const profile = useActiveProfile();
  const { askPin, pinPrompt } = usePinPrompt();
  const settings = useDeviceSettings();
  const now = useNow();

  const [categories, setCategories] = useState<Category[] | null>(null);
  const [categoriesError, setCategoriesError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Category | null>(null);
  const [channels, setChannels] = useState<CatalogItem[] | null>(null);
  const [channelsError, setChannelsError] = useState<string | null>(null);
  const [favorites, setFavorites] = useState<LibraryItem[]>([]);
  const [search, setSearch] = useState('');
  const [preview, setPreview] = useState<CatalogItem | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  // Catégorie reverrouillée (autre catégorie, écran quitté) : l'aperçu s'arrête.
  const parental = useParentalControl(playlist.id, askPin, {
    onRelock: () => {
      setPreview(null);
      setFullscreen(false);
    },
  });
  const lockMenu = useCategoryLockMenu(parental);

  const urlOf = (item: CatalogItem | null) =>
    item?.streamUrl ? applyLiveFormat(item.streamUrl, settings.liveFormat) : undefined;
  const previewUrl = urlOf(preview);
  const { player, reload, notice, audioUnsupported } = useStreamPlayer(previewUrl, preview?.name, 0, { adaptive: true });
  const schedule = useSchedule(playlist, preview);

  useEffect(() => {
    let active = true;
    getCategories(playlist, 'live')
      .then((list) => active && setCategories(list))
      .catch((e: unknown) => active && setCategoriesError(e instanceof Error ? e.message : 'Erreur'));
    void listFavorites(profile.id).then((f) => active && setFavorites(f));
    return () => {
      active = false;
    };
  }, [playlist, profile.id]);

  const liveFavorites = useMemo(
    () => favorites.filter((f) => f.playlistId === playlist.id && f.kind === 'live'),
    [favorites, playlist.id],
  );
  const favoriteIds = useMemo(() => new Set(liveFavorites.map((f) => f.itemId)), [liveFavorites]);

  const handleSelectCategory = async (category: Category) => {
    // Autre catégorie : `unlockedCategoryId` repasse à null AVANT de changer la catégorie active.
    parental.handleSelectCategory(category);
    if (category.id === FAVORITES_ID) parental.relock();
    else if (!(await parental.requestAccess(category))) return;
    setSelected(category);
    setSearch('');
    setChannels(null);
    setChannelsError(null);
    try {
      const items =
        category.id === FAVORITES_ID
          ? await resolveLibraryItems(playlist, liveFavorites)
          : await getCategoryItems(playlist, category);
      setChannels(items);
    } catch (e) {
      setChannelsError(e instanceof Error ? e.message : 'Chargement impossible');
    }
  };

  /** Catégorie affichée reverrouillée : liste des chaînes masquée jusqu'au code. */
  const selectedLocked = !!selected && selected.id !== FAVORITES_ID && !parental.isAccessible(selected);

  const visibleChannels = useMemo(() => {
    if (!channels) return [];
    const query = normalizeChannelName(search);
    return query ? channels.filter((c) => normalizeChannelName(c.name).includes(query)) : channels;
  }, [channels, search]);

  /** Contrôle parental pour une chaîne venant des favoris (catégorie d'origine). */
  const canPlay = async (item: CatalogItem) => {
    if (selected?.id !== FAVORITES_ID) return true;
    const fav = liveFavorites.find((f) => f.itemId === item.id);
    if (!fav?.categoryId) return true;
    return parental.requestAccess({ id: fav.categoryId, kind: 'live', name: fav.categoryName ?? '' });
  };

  const openExternal = async (item: CatalogItem) => {
    const url = urlOf(item);
    if (!url) return;
    player.pause();
    setFullscreen(false);
    try {
      await openInExternalPlayer(url, item.name);
    } catch (e) {
      Alert.alert('Lecteur externe', e instanceof Error ? e.message : 'Ouverture impossible.');
    }
  };

  const playChannel = async (item: CatalogItem) => {
    if (settings.player === 'external' && canUseExternalPlayer) {
      if (!(await canPlay(item))) return;
      void addToHistory(profile.id, playlist.id, item, selected?.name);
      await openExternal(item);
      return;
    }
    if (preview?.id === item.id) {
      setFullscreen(true);
      return;
    }
    if (!(await canPlay(item))) return;
    setPreview(item);
    void addToHistory(profile.id, playlist.id, item, selected?.name);
  };

  const onToggleFavorite = useCallback(
    async (item: CatalogItem) => {
      await toggleFavorite(profile.id, playlist.id, item, selected?.name);
      setFavorites(await listFavorites(profile.id));
    },
    [profile.id, playlist.id, selected?.name],
  );

  // Zapping plein écran (flèches, boutons, glissement, mini-liste) dans la catégorie déjà
  // déverrouillée : pas de nouvelle vérification. Voisines trouvées en O(1) par le lecteur.
  const channelNav: LiveChannelNav | undefined =
    preview && visibleChannels.length > 0
      ? {
          channels: visibleChannels,
          currentId: preview.id,
          categoryName: selected?.name,
          onSelect: (next) => {
            setPreview(next);
            void addToHistory(profile.id, playlist.id, next, selected?.name);
          },
        }
      : undefined;

  const categoryRows: Category[] = useMemo(
    () => [{ id: FAVORITES_ID, kind: 'live', name: '⭐ Favoris' }, ...(categories ?? [])],
    [categories],
  );

  return (
    <View style={styles.root}>
      {/* Colonne 1 : catégories */}
      <View style={styles.colCategories}>
        <Text style={styles.colTitle}>Catégories</Text>
        {categoriesError ? (
          <ErrorView message={categoriesError} />
        ) : categories === null || !parental.ready ? (
          <LoadingView />
        ) : (
          <FlatList
            data={categoryRows}
            keyExtractor={(c) => c.id}
            getItemLayout={(_, i) => ({ length: CATEGORY_ROW_HEIGHT + 6, offset: (CATEGORY_ROW_HEIGHT + 6) * i, index: i })}
            {...LIST_PERFORMANCE}
            renderItem={({ item, index }) => {
              const { locked } = item.id === FAVORITES_ID ? { locked: false } : parental.lockState(item);
              const isSelected = selected?.id === item.id;
              return (
                <Focusable
                  onPress={() => void handleSelectCategory(item)}
                  onLongPress={item.id === FAVORITES_ID ? undefined : () => lockMenu.openMenu(item)}
                  hasTVPreferredFocus={index === 0}
                  focusScale={1.03}
                  accessibilityLabel={`${item.name}${locked ? ', verrouillée' : ''}`}
                  style={[styles.categoryRow, isSelected && styles.categorySelected]}
                >
                  <Text style={styles.categoryText} numberOfLines={1}>
                    {locked ? '🔒 ' : ''}
                    {item.name}
                  </Text>
                </Focusable>
              );
            }}
          />
        )}
        <Text style={styles.hint}>Appui long : code PIN (verrouiller / retirer / modifier)</Text>
      </View>

      {/* Colonne 2 : chaînes */}
      <View style={styles.colChannels}>
        <View style={styles.colHeader}>
          <Text style={[styles.colTitle, styles.colTitleFlex]} numberOfLines={1}>
            {selected ? selected.name : 'Choisissez une catégorie'}
          </Text>
          {selected && selected.id !== FAVORITES_ID ? (
            <Focusable
              onPress={() => lockMenu.openMenu(selected)}
              focusScale={1.05}
              accessibilityLabel={`Code PIN de la catégorie ${selected.name}`}
              style={styles.lockChip}
            >
              <Text style={styles.lockChipText}>
                {parental.lockState(selected).locked ? '🔒 Verrouillée' : '🔓 Code PIN'}
              </Text>
            </Focusable>
          ) : null}
        </View>
        {selected && !selectedLocked ? (
          <TextField label="" value={search} onChangeText={setSearch} placeholder="🔍 Rechercher une chaîne" />
        ) : null}
        {selectedLocked && selected ? (
          <LockedCategoryView name={selected.name} onUnlock={() => void handleSelectCategory(selected)} />
        ) : channelsError ? (
          <ErrorView message={channelsError} onRetry={() => selected && void handleSelectCategory(selected)} />
        ) : selected && channels === null ? (
          <LoadingView label="Chargement des chaînes…" />
        ) : selected && visibleChannels.length === 0 ? (
          <EmptyView message={search ? 'Aucun résultat.' : 'Aucune chaîne.'} />
        ) : (
          <FlatList
            data={visibleChannels}
            keyExtractor={(c) => c.id}
            getItemLayout={(_, i) => ({ length: CHANNEL_ROW_HEIGHT + 6, offset: (CHANNEL_ROW_HEIGHT + 6) * i, index: i })}
            {...LIST_PERFORMANCE}
            ItemSeparatorComponent={Separator}
            renderItem={({ item, index }) => (
              <ChannelRow
                playlist={playlist}
                item={item}
                number={index + 1}
                favorite={favoriteIds.has(item.id)}
                active={preview?.id === item.id}
                onPress={(c) => void playChannel(c)}
                onLongPress={(c) => void onToggleFavorite(c)}
              />
            )}
          />
        )}
        <Text style={styles.hint}>
          {settings.player === 'external'
            ? 'OK : ouvrir dans le lecteur externe · Appui long : favori'
            : 'OK : aperçu · OK ×2 : plein écran · Appui long : favori'}
        </Text>
      </View>

      {/* Colonne 3 : aperçu + EPG */}
      <View style={styles.colPreview}>
        {preview ? (
          <>
            <VideoPlayer
              player={player}
              title={preview.name}
              programme={findCurrent(schedule.programmes, now)}
              isLive
              fullscreen={fullscreen}
              onRequestFullscreen={() => setFullscreen(true)}
              onExitFullscreen={() => setFullscreen(false)}
              channelNav={channelNav}
              onRetry={reload}
              onOpenExternal={canUseExternalPlayer ? () => void openExternal(preview) : undefined}
              audioUnsupported={audioUnsupported}
              onChangeSource={() => setFullscreen(false)}
              notice={notice}
            />
            <Text style={styles.previewTitle} numberOfLines={1}>
              {preview.name}
            </Text>
            <EpgDetails {...schedule} upcomingCount={5} />
          </>
        ) : (
          <View style={styles.previewPlaceholder}>
            <Text style={styles.hint}>
              {settings.player === 'external'
                ? 'Lecteur externe activé (Paramètres › Lecture & Formats)'
                : 'Sélectionnez une chaîne pour l’aperçu'}
            </Text>
          </View>
        )}
      </View>
      {lockMenu.menu}
      {pinPrompt}
    </View>
  );
}

const Separator = () => <View style={{ height: 6 }} />;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    flexDirection: 'row',
    gap: 20,
  },
  colCategories: {
    flex: 2,
    gap: 8,
  },
  colChannels: {
    flex: 3.2,
    gap: 8,
  },
  colPreview: {
    flex: 3.8,
    gap: 12,
  },
  colTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '800',
  },
  colHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  colTitleFlex: {
    flex: 1,
    minWidth: 0,
  },
  lockChip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: colors.surfaceAlt,
  },
  lockChipText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  categoryRow: {
    height: CATEGORY_ROW_HEIGHT,
    marginBottom: 6,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: colors.surface,
  },
  categorySelected: {
    backgroundColor: colors.primary,
  },
  categoryText: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '600',
  },
  hint: {
    color: colors.textMuted,
    fontSize: 12,
  },
  previewTitle: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
  },
  previewPlaceholder: {
    aspectRatio: 16 / 9,
    borderRadius: 12,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
