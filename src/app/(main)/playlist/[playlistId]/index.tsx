import { useCallback, useEffect, useState } from 'react';
import { Alert, FlatList, StyleSheet, Text, View } from 'react-native';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';

import { Button } from '@/components/Button';
import { useCategoryLockMenu } from '@/components/CategoryLockMenu';
import { Focusable } from '@/components/Focusable';
import { Screen } from '@/components/Screen';
import { SegmentedTabs } from '@/components/SegmentedTabs';
import { EmptyView, ErrorView, LoadingView } from '@/components/StateViews';
import { LiveTvLayout } from '@/components/live/LiveTvLayout';
import { PosterBrowser } from '@/components/media/PosterBrowser';
import { useActiveProfile } from '@/context/ProfileContext';
import { useDeviceType } from '@/hooks/useDeviceType';
import { useParentalControl } from '@/hooks/useParentalControl';
import { usePinPrompt } from '@/hooks/usePinPrompt';
import { clearCatalogCache, getAvailableKinds, getCategories } from '@/services/catalog';
import { clearEpgCache } from '@/services/epg/epgService';
import { clearMediaIndex } from '@/services/mediaIndex';
import { purgePlaylistFromLibrary } from '@/storage/libraryRepository';
import { deletePlaylist, getPlaylist } from '@/storage/playlistRepository';
import { colors, CONTENT_KIND_LABELS } from '@/theme';
import type { Category, ContentKind, Playlist } from '@/types/models';
import { describeAccount } from '@/utils/format';

const ROW_HEIGHT = 64;

export default function PlaylistCategoriesScreen() {
  const { playlistId } = useLocalSearchParams<{ playlistId: string }>();
  const profile = useActiveProfile();
  const { isTV } = useDeviceType();
  const { askPin, pinPrompt } = usePinPrompt();
  const parental = useParentalControl(playlistId, askPin);
  const lockMenu = useCategoryLockMenu(parental);

  const [playlist, setPlaylist] = useState<Playlist | null>(null);
  const [kinds, setKinds] = useState<ContentKind[]>([]);
  const [kind, setKind] = useState<ContentKind>('live');
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  // Relu à chaque retour sur l'écran (après modification de la playlist).
  useFocusEffect(
    useCallback(() => {
      let active = true;
      void getPlaylist(profile.id, playlistId).then((p) => active && setPlaylist(p));
      return () => {
        active = false;
      };
    }, [profile.id, playlistId]),
  );

  useEffect(() => {
    if (!playlist) return;
    let active = true;
    (async () => {
      const available = await getAvailableKinds(playlist);
      if (!active) return;
      setKinds(available);
      const current = available.includes(kind) ? kind : available[0];
      if (!current) {
        setCategories([]);
        return;
      }
      if (current !== kind) setKind(current);
      const list = await getCategories(playlist, current);
      if (active) setCategories(list);
    })().catch((e: unknown) => {
      if (active) setError(e instanceof Error ? e.message : 'Chargement impossible.');
    });
    return () => {
      active = false;
    };
  }, [playlist, kind, reloadToken]);

  const resetList = () => {
    setCategories(null);
    setError(null);
  };

  const changeKind = (next: ContentKind) => {
    // Sur TV, l'onglet déjà actif peut recevoir le focus : ne rien recharger.
    if (next === kind) return;
    resetList();
    setKind(next);
  };

  const refresh = () => {
    clearCatalogCache(playlistId);
    clearMediaIndex(playlistId);
    resetList();
    setReloadToken((t) => t + 1);
  };

  const confirmDelete = () => {
    if (!playlist) return;
    Alert.alert(`Supprimer « ${playlist.name} » ?`, 'Ses favoris, historique et verrous seront effacés.', [
      { text: 'Annuler', style: 'cancel' },
      {
        text: 'Supprimer',
        style: 'destructive',
        onPress: async () => {
          await deletePlaylist(profile.id, playlistId);
          await purgePlaylistFromLibrary(profile.id, playlistId);
          clearCatalogCache(playlistId);
          clearEpgCache(playlistId);
          clearMediaIndex(playlistId);
          router.back();
        },
      },
    ]);
  };

  const openCategory = useCallback(
    (category: Category) =>
      router.push({
        pathname: '/playlist/[playlistId]/category',
        params: { playlistId, kind: category.kind, categoryId: category.id, name: category.name },
      }),
    [playlistId],
  );

  const hasUnprotectedLocks =
    !parental.hasParentalPin && (categories ?? []).some((c) => parental.lockState(c).locked);

  const account = playlist?.type === 'xtream' && playlist.account ? describeAccount(playlist.account) : null;

  return (
    <Screen contentStyle={styles.content}>
      <Stack.Screen options={{ title: playlist?.name ?? 'Playlist' }} />

      <View style={styles.toolbar}>
        {kinds.length > 1 ? (
          <SegmentedTabs<ContentKind>
            value={kind}
            onChange={changeKind}
            options={kinds.map((k) => ({ value: k, label: CONTENT_KIND_LABELS[k] }))}
          />
        ) : null}
        <View style={[styles.toolbarActions, !isTV && styles.toolbarActionsMobile]}>
          <Button
            label="↻ Actualiser"
            variant="secondary"
            onPress={refresh}
            style={!isTV && styles.actionMobile}
          />
          <Button
            label="✏️ Modifier"
            variant="secondary"
            onPress={() =>
              router.push({ pathname: '/playlist/[playlistId]/edit', params: { playlistId } })
            }
            style={!isTV && styles.actionMobile}
          />
          <Button
            label="🗑 Supprimer"
            variant="ghost"
            onPress={confirmDelete}
            style={!isTV && [styles.actionMobile, styles.deleteMobile]}
          />
        </View>
      </View>

      {account ? (
        <Text style={styles.meta}>
          Compte : <Text style={{ color: colors[account.tone] }}>{account.label}</Text> · Expiration :{' '}
          {account.expiry}
        </Text>
      ) : null}

      {kind === 'live' && !isTV && categories && categories.length > 0 ? (
        <Text style={styles.meta}>🔒 / appui long sur une catégorie : verrouiller, retirer ou modifier le code PIN.</Text>
      ) : null}

      {hasUnprotectedLocks ? (
        <View style={styles.banner}>
          <Text style={styles.bannerText}>
            🔞 Des catégories sont verrouillées mais aucun code PIN parental n’est défini. Il vous
            sera demandé d’en créer un à leur ouverture (ou via Paramètres).
          </Text>
        </View>
      ) : null}

      {(kind === 'vod' || kind === 'series') && playlist && !error ? (
        // Films / Séries : grille d'affiches avec catégories et recherche.
        <PosterBrowser key={`${playlist.id}:${kind}:${reloadToken}`} playlist={playlist} kind={kind} />
      ) : isTV && kind === 'live' && playlist && !error ? (
        // Android TV : mise en page 3 colonnes (catégories | chaînes | aperçu + EPG).
        <LiveTvLayout key={`${playlist.id}:${reloadToken}`} playlist={playlist} />
      ) : error ? (
        <ErrorView message={error} onRetry={refresh} />
      ) : categories === null || !parental.ready ? (
        <LoadingView label="Chargement des catégories…" />
      ) : categories.length === 0 ? (
        <EmptyView message="Aucune catégorie." />
      ) : (
        <FlatList
          data={categories}
          keyExtractor={(c) => `${c.kind}:${c.id}`}
          getItemLayout={(_, index) => ({ length: ROW_HEIGHT + 8, offset: (ROW_HEIGHT + 8) * index, index })}
          initialNumToRender={15}
          windowSize={7}
          contentContainerStyle={styles.list}
          renderItem={({ item, index }) => {
            const { locked, autoDetected } = parental.lockState(item);
            return (
              <View style={styles.row}>
                <Focusable
                  onPress={() => openCategory(item)}
                  onLongPress={() => lockMenu.openMenu(item)}
                  hasTVPreferredFocus={isTV && index === 0}
                  focusScale={1.02}
                  accessibilityLabel={`${item.name}${locked ? ', verrouillée' : ''}`}
                  style={styles.rowMain}
                >
                  <View style={styles.rowTitleBox}>
                    <Text style={styles.rowTitle} numberOfLines={1} ellipsizeMode="tail">
                      {locked ? '🔒 ' : ''}
                      {item.name}
                    </Text>
                  </View>
                  {autoDetected ? <Text style={styles.autoBadge}>Adulte détecté</Text> : null}
                </Focusable>
                <Focusable
                  onPress={() => lockMenu.openMenu(item)}
                  accessibilityLabel={`Code PIN de la catégorie ${item.name} (${locked ? 'verrouillée' : 'non verrouillée'})`}
                  focusScale={1.1}
                  style={[styles.lockButton, locked && styles.lockButtonActive]}
                >
                  <Text style={styles.lockIcon}>{locked ? '🔒' : '🔓'}</Text>
                </Focusable>
              </View>
            );
          }}
        />
      )}
      {lockMenu.menu}
      {pinPrompt}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: 12,
  },
  toolbar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  toolbarActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  // Mobile : les 3 boutons se partagent toute la largeur, sans jamais déborder.
  toolbarActionsMobile: {
    width: '100%',
    flexWrap: 'nowrap',
  },
  actionMobile: {
    flex: 1,
    paddingHorizontal: 6,
    minHeight: 44,
  },
  deleteMobile: {
    borderWidth: 1,
    borderColor: colors.surfaceAlt,
  },
  meta: {
    color: colors.textMuted,
    fontSize: 14,
  },
  banner: {
    backgroundColor: 'rgba(245,158,11,0.15)',
    borderColor: colors.warning,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
  },
  bannerText: {
    color: colors.warning,
    fontSize: 14,
  },
  list: {
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
  row: {
    width: '100%',
    height: ROW_HEIGHT,
    marginBottom: 8,
    flexDirection: 'row',
    gap: 8,
  },
  rowMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.surface,
    borderRadius: 12,
    paddingHorizontal: 16,
  },
  rowTitleBox: {
    flex: 1,
    minWidth: 0,
  },
  rowTitle: {
    flexShrink: 1,
    color: colors.text,
    fontSize: 17,
    fontWeight: '600',
  },
  autoBadge: {
    flexShrink: 0,
    color: colors.warning,
    fontSize: 12,
    fontWeight: '700',
  },
  lockButton: {
    width: ROW_HEIGHT,
    flexShrink: 0,
    borderRadius: 12,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lockButtonActive: {
    backgroundColor: 'rgba(239,68,68,0.25)',
  },
  lockIcon: {
    fontSize: 22,
  },
});
