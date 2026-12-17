import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, View, type HostInstance, type LayoutChangeEvent } from 'react-native';
import { Image } from 'expo-image';
import { useFocusEffect } from 'expo-router';

import { Focusable } from '@/components/Focusable';
import { openQuickListMenu } from '@/components/media/QuickListMenu';
import { requestFocus } from '@/components/player/tvFocus';
import { Screen, TAB_EDGES } from '@/components/Screen';
import { SegmentedTabs } from '@/components/SegmentedTabs';
import { FilterChipRow, type ChipOption } from '@/components/search/FilterChipRow';
import { EmptyView, LoadingView } from '@/components/StateViews';
import { openActionMenu, type MenuAction } from '@/components/ui/ActionMenu';
import { showToast } from '@/components/ui/Toast';
import { useActiveProfile } from '@/context/ProfileContext';
import { useDeviceType } from '@/hooks/useDeviceType';
import { useStableCallback } from '@/hooks/useStableCallback';
import {
  continueWatching,
  itemKey,
  loadDiscoveryCatalog,
  type ContinueItem,
  type DiscoveryCatalog,
  type DiscoveryItem,
  type LiveShortcut,
} from '@/services/discovery';
import { formatRating, resolveRating } from '@/services/ratings';
import { onSyncApplied } from '@/services/sync/syncEngine';
import { getProgressMap, type ProgressMap } from '@/storage/progressRepository';
import {
  libraryItemKey,
  removeFromFavorites,
  removeFromWatchLater,
  useFavorites,
  useUserListsLoaded,
  useWatchLater,
} from '@/store/userListsStore';
import { removeFromWatchHistory } from '@/store/watchHistoryStore';
import { colors } from '@/theme';
import type { LibraryItem } from '@/types/models';
import { openContinueDetail, openDetail, resume, zapTo } from '@/utils/discoveryNavigation';
import { gridPerformance } from '@/utils/listPerformance';

type ListTab = 'continue' | 'favorites' | 'watchLater';
type KindFilter = 'all' | 'vod' | 'series' | 'live';

const GAP = 12;
const TV_COLUMNS = 6;
const MOBILE_MIN_CARD = 112;
const TITLE_HEIGHT = 40;
const REMOVE_HEIGHT = 40;
/** Tentatives de focus sur la carte voisine (la grille est redessinée entre-temps). */
const FOCUS_RETRY_MS = [0, 120, 320];

/** Carte de la grille, quelle que soit la liste (film, série, chaîne, reprise). */
interface GridEntry {
  key: string;
  kind: 'vod' | 'series' | 'live';
  title: string;
  meta: string;
  image?: string;
  imageFit: 'cover' | 'contain';
  /** 0-1 (« Reprendre la lecture »). */
  progress?: number;
  open: () => void;
  remove: () => void;
  removeLabel: string;
  /** Libellé court du bouton de la carte. */
  removeShort: string;
  menuActions: MenuAction[];
}

const mediaMeta = (d: DiscoveryItem) =>
  [d.kind === 'series' ? 'Série' : 'Film', d.year, formatRating(resolveRating(d.key, d.rating))].filter(Boolean).join(' · ');

/**
 * Onglet « Mes listes » : ⏯ Reprendre la lecture, ❤️ Favoris (films, séries,
 * chaînes) et 🔖 À regarder plus tard, sous-filtres avec compteurs. Grille
 * virtualisée ; « ✕ Retirer » (ou appui long → mini-menu) donne le focus D-Pad
 * à la carte voisine, jamais au menu latéral. Seuls les éléments encore
 * présents et autorisés (catégories verrouillées exclues) sont affichés.
 */
export function UserListsScreen() {
  const profile = useActiveProfile();
  const { isTV } = useDeviceType();
  const favorites = useFavorites();
  const watchLater = useWatchLater();
  const loaded = useUserListsLoaded();
  const [tab, setTab] = useState<ListTab>('favorites');
  const [kind, setKind] = useState<KindFilter>('all');
  const [catalog, setCatalog] = useState<DiscoveryCatalog | null>(null);
  const [progress, setProgress] = useState<ProgressMap | null>(null);
  /** Reprises retirées : masquées aussitôt, avant l'écriture disque. */
  const [hiddenContinue, setHiddenContinue] = useState<ReadonlySet<string>>(() => new Set());
  const [gridWidth, setGridWidth] = useState(0);

  const reloadProgress = useCallback(() => {
    void getProgressMap(profile.id).then(setProgress);
  }, [profile.id]);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      reloadProgress();
      loadDiscoveryCatalog(profile.id)
        .then((c) => active && setCatalog((prev) => (prev?.signature === c.signature ? prev : c)))
        .catch(() => undefined);
      return () => {
        active = false;
      };
    }, [profile.id, reloadProgress]),
  );
  // Progression reçue d'un autre appareil du foyer.
  useEffect(() => onSyncApplied(({ progress: changed }) => changed && reloadProgress()), [reloadProgress]);

  // --- Actions -----------------------------------------------------------------------------

  const removeContinue = useStableCallback((c: ContinueItem) => {
    setHiddenContinue((prev) => new Set(prev).add(c.key));
    showToast(`« ${c.title} » retiré de Reprendre la lecture`);
    void removeFromWatchHistory(profile.id, c.key).then(reloadProgress, reloadProgress);
  });
  const removeFavorite = useStableCallback((key: string, title: string) => {
    removeFromFavorites(key);
    showToast(`💔 « ${title} » retiré de vos favoris`);
  });
  const removeLater = useStableCallback((key: string, title: string) => {
    removeFromWatchLater(key);
    showToast(`« ${title} » retiré de « À regarder plus tard »`);
  });

  // --- Données ------------------------------------------------------------------------------

  const mediaEntry = useCallback(
    (d: DiscoveryItem, list: 'favorites' | 'watchLater'): GridEntry => ({
      key: d.key,
      kind: d.kind,
      title: d.title,
      meta: mediaMeta(d),
      image: d.poster,
      imageFit: 'cover',
      open: () => openDetail(d),
      remove: () => (list === 'favorites' ? removeFavorite(d.key, d.title) : removeLater(d.key, d.title)),
      removeLabel: list === 'favorites' ? '❤️ Retirer des favoris' : '🔖 Retirer de « À regarder plus tard »',
      removeShort: list === 'favorites' ? '✕ Retirer' : '✓ Vu / Retirer',
      menuActions: [
        { label: 'ℹ️ Ouvrir la fiche', onPress: () => openDetail(d) },
        {
          label: list === 'favorites' ? '🔖 À regarder plus tard…' : '❤️ Favoris…',
          onPress: () => openQuickListMenu({ playlistId: d.playlist.id, item: d.item, categoryName: d.categoryName }, d.title),
        },
      ],
    }),
    [removeFavorite, removeLater],
  );

  const resolveMedia = useCallback(
    (entries: LibraryItem[]) =>
      catalog
        ? entries
            .filter((e) => e.kind === 'vod' || e.kind === 'series')
            .map((e) => catalog.byKey.get(libraryItemKey(e)))
            .filter((d): d is DiscoveryItem => !!d)
        : [],
    [catalog],
  );

  const favoriteEntries = useMemo((): GridEntry[] => {
    if (!catalog) return [];
    const media = resolveMedia(favorites).map((d) => mediaEntry(d, 'favorites'));
    // Chaînes favorites encore présentes et autorisées.
    const channels = favorites
      .filter((f) => f.kind === 'live')
      .flatMap((f): GridEntry[] => {
        const playlist = catalog.playlists.find((p) => p.id === f.playlistId);
        if (!playlist || !catalog.isAllowed(f.playlistId, 'live', f.categoryId ?? '')) return [];
        const shortcut: LiveShortcut = { key: itemKey(f.playlistId, 'live', f.itemId), playlist, item: f, favorite: true };
        return [
          {
            key: shortcut.key,
            kind: 'live',
            title: f.name,
            meta: ['Chaîne', f.categoryName].filter(Boolean).join(' · '),
            image: f.logo,
            imageFit: 'contain',
            open: () => zapTo(shortcut),
            remove: () => removeFavorite(shortcut.key, f.name),
            removeLabel: '❤️ Retirer des favoris',
            removeShort: '✕ Retirer',
            menuActions: [{ label: '▶ Regarder la chaîne', onPress: () => zapTo(shortcut) }],
          },
        ];
      });
    return [...media, ...channels];
  }, [catalog, favorites, resolveMedia, mediaEntry, removeFavorite]);

  const watchLaterEntries = useMemo(
    () => resolveMedia(watchLater).map((d) => mediaEntry(d, 'watchLater')),
    [resolveMedia, watchLater, mediaEntry],
  );

  const continueEntries = useMemo((): GridEntry[] => {
    if (!catalog || !progress) return [];
    return continueWatching(catalog, progress)
      .filter((c) => !hiddenContinue.has(c.key))
      .map((c) => ({
        key: c.key,
        kind: c.kind === 'vod' ? 'vod' : 'series',
        title: c.title,
        meta: `${c.subtitle ?? ''}${c.subtitle ? ' · ' : ''}${Math.round(c.ratio * 100)} % vu`,
        image: c.logo,
        imageFit: 'cover',
        progress: c.ratio,
        open: () => resume(c),
        remove: () => removeContinue(c),
        removeLabel: '⏯ Retirer de Reprendre la lecture',
        removeShort: '✕ Retirer',
        menuActions: [
          { label: '▶ Reprendre', onPress: () => resume(c) },
          { label: 'ℹ️ Ouvrir la fiche', onPress: () => openContinueDetail(c) },
        ],
      }));
  }, [catalog, progress, hiddenContinue, removeContinue]);

  const source = tab === 'continue' ? continueEntries : tab === 'favorites' ? favoriteEntries : watchLaterEntries;
  const counts = useMemo(
    () => ({
      all: source.length,
      vod: source.filter((d) => d.kind === 'vod').length,
      series: source.filter((d) => d.kind === 'series').length,
      live: source.filter((d) => d.kind === 'live').length,
    }),
    [source],
  );
  // Filtre « Chaînes » sans objet hors des favoris : retour à « Tous ».
  const activeKind: KindFilter = kind === 'live' && tab !== 'favorites' ? 'all' : kind;
  const items = useMemo(() => (activeKind === 'all' ? source : source.filter((d) => d.kind === activeKind)), [source, activeKind]);
  const hidden =
    tab === 'continue'
      ? 0
      : (tab === 'favorites' ? favorites : watchLater).length - (tab === 'favorites' ? favoriteEntries : watchLaterEntries).length;

  const tabOptions: { value: ListTab; label: string }[] = [
    { value: 'continue', label: `⏯ Reprendre (${continueEntries.length})` },
    { value: 'favorites', label: `❤️ Favoris (${favoriteEntries.length})` },
    { value: 'watchLater', label: `🔖 À regarder plus tard (${watchLaterEntries.length})` },
  ];
  const kindOptions: ChipOption<KindFilter>[] = [
    { value: 'all', label: `Tous (${counts.all})` },
    { value: 'vod', label: `🎬 Films (${counts.vod})` },
    { value: 'series', label: `🎞️ Séries (${counts.series})` },
    ...(tab === 'favorites' ? [{ value: 'live' as const, label: `📺 Chaînes (${counts.live})` }] : []),
  ];

  // --- Grille et focus ------------------------------------------------------------------------

  const columns = isTV ? TV_COLUMNS : Math.max(3, Math.floor((gridWidth + GAP) / (MOBILE_MIN_CARD + GAP)));
  const cardWidth = gridWidth > 0 ? Math.floor((gridWidth - GAP * (columns - 1)) / columns) : 0;
  const cardHeight = Math.round(cardWidth * 1.5) + TITLE_HEIGHT + REMOVE_HEIGHT;
  const onGridLayout = (e: LayoutChangeEvent) => setGridWidth(Math.floor(e.nativeEvent.layout.width));

  /** Vues des affiches et du titre de liste vide (focus impératif après un retrait). */
  const posterRefs = useRef(new Map<string, HostInstance>());
  const emptyRef = useRef<HostInstance>(null);
  const registerPoster = useStableCallback((key: string, node: HostInstance | null) => {
    if (node) posterRefs.current.set(key, node);
    else posterRefs.current.delete(key);
  });

  /** Retire la carte puis donne le focus D-Pad à sa voisine (ou au titre de la liste vidée). */
  const remove = useStableCallback((key: string) => {
    const index = items.findIndex((i) => i.key === key);
    const entry = items[index];
    if (!entry) return;
    const neighbour = items[index + 1] ?? items[index - 1];
    entry.remove();
    if (!isTV) return;
    for (const ms of FOCUS_RETRY_MS) {
      setTimeout(() => {
        const node = neighbour ? posterRefs.current.get(neighbour.key) : emptyRef.current;
        if (node) requestFocus({ current: node });
      }, ms);
    }
  });
  const open = useStableCallback((key: string) => items.find((i) => i.key === key)?.open());
  /** Appui long (doigt ou OK maintenu) : mini-menu d'actions rapides. */
  const longPress = useStableCallback((key: string) => {
    const entry = items.find((i) => i.key === key);
    if (!entry) return;
    openActionMenu(entry.title, [{ label: entry.removeLabel, destructive: true, onPress: () => remove(key) }, ...entry.menuActions]);
  });

  const emptyMessage =
    tab === 'continue'
      ? 'Rien à reprendre : les films et épisodes commencés apparaîtront ici.'
      : tab === 'favorites'
        ? 'Aucun favori pour l’instant. Sur une fiche, appuyez sur « ❤️ Favoris » (ou appui long sur une affiche).'
        : 'Rien à regarder plus tard. Sur une fiche, appuyez sur « 🔖 À regarder plus tard » (ou appui long sur une affiche).';
  const ready = loaded && !!catalog && (tab !== 'continue' || !!progress);

  return (
    <Screen edges={TAB_EDGES}>
      <View style={[styles.root, isTV && styles.rootTV]}>
        {isTV ? <Text style={styles.tvTitle}>Mes listes</Text> : null}
        <SegmentedTabs options={tabOptions} value={tab} onChange={setTab} changeOnFocus={false} />
        <FilterChipRow label="Type" options={kindOptions} value={activeKind} onChange={setKind} />
        {hidden > 0 ? (
          <Text style={styles.muted}>
            ℹ️ {hidden} élément{hidden > 1 ? 's' : ''} masqué{hidden > 1 ? 's' : ''} (playlist absente ou catégorie verrouillée).
          </Text>
        ) : null}
        <View style={styles.grid} onLayout={onGridLayout}>
          {!ready ? (
            <LoadingView label="Chargement de vos listes…" />
          ) : items.length === 0 ? (
            // Focusable : cible du focus quand le dernier élément vient d'être retiré.
            <Focusable ref={emptyRef} onPress={() => undefined} focusScale={1} accessibilityLabel={emptyMessage} style={styles.empty}>
              <EmptyView message={source.length > 0 ? 'Aucun élément de ce type dans la liste.' : emptyMessage} />
            </Focusable>
          ) : cardWidth > 0 ? (
            <FlatList
              key={`${tab}-${columns}`}
              data={items}
              numColumns={columns}
              keyExtractor={(d) => d.key}
              columnWrapperStyle={{ gap: GAP }}
              contentContainerStyle={styles.gridContent}
              getItemLayout={(_, row) => ({ length: cardHeight + GAP, offset: (cardHeight + GAP) * row, index: row })}
              {...gridPerformance(columns)}
              renderItem={({ item }) => (
                <ListCard
                  entryKey={item.key}
                  title={item.title}
                  meta={item.meta}
                  image={item.image}
                  imageFit={item.imageFit}
                  progress={item.progress}
                  removeShort={item.removeShort}
                  width={cardWidth}
                  height={cardHeight}
                  isTV={isTV}
                  onOpen={open}
                  onRemove={remove}
                  onLongPress={longPress}
                  registerPoster={registerPoster}
                />
              )}
            />
          ) : null}
        </View>
      </View>
    </Screen>
  );
}

interface ListCardProps {
  entryKey: string;
  title: string;
  meta: string;
  image?: string;
  imageFit: 'cover' | 'contain';
  progress?: number;
  removeShort: string;
  width: number;
  height: number;
  isTV: boolean;
  /** Callbacks d'identité stable (`useStableCallback`), appelés avec la clé de la carte. */
  onOpen: (key: string) => void;
  onRemove: (key: string) => void;
  onLongPress: (key: string) => void;
  registerPoster: (key: string, node: HostInstance | null) => void;
}

/** Carte de la grille : affiche (ouvre, appui long = mini-menu) + bouton de retrait. Ne dépend que de ses données. */
const ListCard = memo(function ListCard({
  entryKey,
  title,
  meta,
  image,
  imageFit,
  progress,
  removeShort,
  width,
  height,
  isTV,
  onOpen,
  onRemove,
  onLongPress,
  registerPoster,
}: ListCardProps) {
  return (
    <View style={{ width, height, marginBottom: GAP }}>
      <Focusable
        ref={(node) => registerPoster(entryKey, node)}
        onPress={() => onOpen(entryKey)}
        onLongPress={() => onLongPress(entryKey)}
        focusScale={1.03}
        accessibilityLabel={`${title}, ${meta}`}
        style={[styles.poster, { height: Math.round(width * 1.5) }]}
      >
        {image ? (
          <Image
            source={image}
            style={imageFit === 'contain' ? styles.logo : StyleSheet.absoluteFill}
            contentFit={imageFit}
            recyclingKey={entryKey}
            cachePolicy="memory-disk"
            // TV : aucune animation d'apparition (défilement D-Pad fluide).
            transition={isTV ? 0 : 120}
          />
        ) : (
          <Text style={styles.letter}>{title.charAt(0).toUpperCase()}</Text>
        )}
        {progress !== undefined ? (
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${Math.round(progress * 100)}%` }]} />
          </View>
        ) : null}
      </Focusable>
      <View style={styles.texts}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.meta} numberOfLines={1}>
          {meta}
        </Text>
      </View>
      <Focusable
        // Jamais `disabled` : le retrait rend le focus à la carte voisine.
        onPress={() => onRemove(entryKey)}
        focusScale={1.03}
        accessibilityLabel={`Retirer ${title} de la liste`}
        style={styles.remove}
      >
        <Text style={styles.removeText} numberOfLines={1}>
          {removeShort}
        </Text>
      </Focusable>
    </View>
  );
});

const styles = StyleSheet.create({
  root: {
    flex: 1,
    gap: 12,
    padding: 16,
  },
  rootTV: {
    paddingHorizontal: 32,
    paddingTop: 24,
  },
  tvTitle: {
    color: colors.text,
    fontSize: 26,
    fontWeight: '900',
  },
  muted: {
    color: colors.textMuted,
    fontSize: 13,
  },
  grid: {
    flex: 1,
  },
  gridContent: {
    paddingBottom: 32,
  },
  empty: {
    flex: 1,
    borderRadius: 12,
  },
  poster: {
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: colors.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logo: {
    width: '80%',
    height: '60%',
  },
  letter: {
    color: colors.textMuted,
    fontSize: 32,
    fontWeight: '800',
  },
  progressTrack: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 4,
    backgroundColor: 'rgba(255,255,255,0.25)',
  },
  progressFill: {
    height: 4,
    backgroundColor: '#00D2FF',
  },
  texts: {
    height: TITLE_HEIGHT,
    justifyContent: 'center',
  },
  title: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  meta: {
    color: colors.textMuted,
    fontSize: 12,
  },
  remove: {
    height: REMOVE_HEIGHT - 4,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceAlt,
  },
  removeText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
});
