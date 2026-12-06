import { useCallback, useEffect, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';

import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { SegmentedTabs } from '@/components/SegmentedTabs';
import { EmptyView, ErrorView, LoadingView } from '@/components/StateViews';
import { LiveCategoryList } from '@/components/live/LiveCategoryList';
import { LiveTvLayout } from '@/components/live/LiveTvLayout';
import { PosterBrowser } from '@/components/media/PosterBrowser';
import { useActiveProfile } from '@/context/ProfileContext';
import { useDeviceType } from '@/hooks/useDeviceType';
import { clearCatalogCache, getAvailableKinds } from '@/services/catalog';
import { clearEpgCache } from '@/services/epg/epgService';
import { clearMediaIndex } from '@/services/mediaIndex';
import { deletePlaylist, describeSharing, getPlaylist } from '@/storage/playlistRepository';
import { colors, CONTENT_KIND_LABELS } from '@/theme';
import type { ContentKind, Playlist } from '@/types/models';
import { describeAccount } from '@/utils/format';
import { goBack } from '@/utils/navigation';

export default function PlaylistCategoriesScreen() {
  const { playlistId } = useLocalSearchParams<{ playlistId: string }>();
  const profile = useActiveProfile();
  const { isTV } = useDeviceType();

  const [playlist, setPlaylist] = useState<Playlist | null | undefined>(undefined);
  const [kinds, setKinds] = useState<ContentKind[] | null>(null);
  const [kind, setKind] = useState<ContentKind>('live');
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  // Relu à chaque retour sur l'écran (modification, partage retiré…).
  useFocusEffect(
    useCallback(() => {
      let active = true;
      void getPlaylist(profile.id, playlistId).then((p) => {
        if (!active) return;
        // Même contenu : on garde l'objet (pas de rechargement des listes).
        setPlaylist((prev) => (prev && p && JSON.stringify(prev) === JSON.stringify(p) ? prev : p));
      });
      return () => {
        active = false;
      };
    }, [profile.id, playlistId]),
  );

  useEffect(() => {
    if (!playlist) return;
    let active = true;
    getAvailableKinds(playlist)
      .then((available) => {
        if (!active) return;
        setKinds(available);
        setKind((current) => (available.includes(current) ? current : (available[0] ?? current)));
      })
      .catch((e: unknown) => active && setError(e instanceof Error ? e.message : 'Chargement impossible.'));
    return () => {
      active = false;
    };
  }, [playlist, reloadToken]);

  const changeKind = (next: ContentKind) => {
    // Sur TV, l'onglet déjà actif peut recevoir le focus : ne rien recharger.
    if (next !== kind) setKind(next);
  };

  const refresh = () => {
    clearCatalogCache(playlistId);
    clearMediaIndex(playlistId);
    setError(null);
    setKinds(null);
    setReloadToken((t) => t + 1);
  };

  const confirmDelete = () => {
    if (!playlist) return;
    const shared = playlist.sharedWith === 'all' || (playlist.sharedWith?.length ?? 0) > 1;
    Alert.alert(
      `Supprimer « ${playlist.name} » ?`,
      `${shared ? 'Elle sera retirée de TOUS les profils qui y ont accès. ' : ''}Favoris, historique et verrous associés seront effacés.`,
      [
        { text: 'Annuler', style: 'cancel' },
        {
          text: 'Supprimer',
          style: 'destructive',
          onPress: async () => {
            await deletePlaylist(playlistId);
            clearCatalogCache(playlistId);
            clearEpgCache(playlistId);
            clearMediaIndex(playlistId);
            goBack();
          },
        },
      ],
    );
  };

  const account = playlist?.type === 'xtream' && playlist.account ? describeAccount(playlist.account) : null;

  if (playlist === null) {
    return (
      <Screen>
        <EmptyView message="Cette playlist n’existe plus ou n’est pas partagée avec ce profil." />
      </Screen>
    );
  }

  return (
    <Screen contentStyle={styles.content}>
      <Stack.Screen options={{ title: playlist?.name ?? 'Playlist' }} />

      <View style={styles.toolbar}>
        {kinds && kinds.length > 1 ? (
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

      {playlist ? (
        <Text style={styles.meta}>
          {account ? (
            <>
              Compte : <Text style={{ color: colors[account.tone] }}>{account.label}</Text> · Expiration :{' '}
              {account.expiry} ·{' '}
            </>
          ) : null}
          {describeSharing(playlist)}
        </Text>
      ) : null}

      {error ? (
        <ErrorView message={error} onRetry={refresh} />
      ) : !playlist || kinds === null ? (
        <LoadingView label="Chargement de la playlist…" />
      ) : kinds.length === 0 ? (
        <EmptyView message="Cette playlist est vide." />
      ) : kind === 'vod' || kind === 'series' ? (
        // Films / Séries : grille d'affiches avec catégories, tri et recherche.
        <PosterBrowser key={`${playlist.id}:${kind}:${reloadToken}`} playlist={playlist} kind={kind} />
      ) : isTV ? (
        // Android TV : mise en page 3 colonnes (catégories | chaînes | aperçu + EPG).
        <LiveTvLayout key={`${playlist.id}:${reloadToken}`} playlist={playlist} />
      ) : (
        <LiveCategoryList key={`${playlist.id}:${reloadToken}`} playlist={playlist} />
      )}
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
});
