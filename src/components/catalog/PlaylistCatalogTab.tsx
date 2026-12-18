import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';

import { Button } from '@/components/Button';
import { Focusable } from '@/components/Focusable';
import { Screen, TAB_EDGES } from '@/components/Screen';
import { LoadingView } from '@/components/StateViews';
import { HomeSkeletonLoader } from '@/components/ui/HomeSkeletonLoader';
import { TextField } from '@/components/TextField';
import { LiveQuickSearch } from '@/components/live/LiveQuickSearch';
import { LiveCategoryList } from '@/components/live/LiveCategoryList';
import { LiveTvLayout } from '@/components/live/LiveTvLayout';
import { PosterBrowser } from '@/components/media/PosterBrowser';
import { useActiveProfile } from '@/context/ProfileContext';
import { useDeviceType } from '@/hooks/useDeviceType';
import { getAvailableKinds } from '@/services/catalog';
import { listPlaylists } from '@/storage/playlistRepository';
import { colors, CONTENT_KIND_LABELS } from '@/theme';
import type { ContentKind, Playlist } from '@/types/models';

/** Playlist choisie dans chaque onglet, conservée pendant la session. */
const lastSelected: Partial<Record<ContentKind, string>> = {};

const EMPTY_MESSAGES: Record<ContentKind, string> = {
  live: 'Aucune chaîne TV dans les playlists de ce profil.',
  vod: 'Aucun film dans les playlists de ce profil.',
  series: 'Aucune série dans les playlists de ce profil.',
};

/**
 * Onglets « Direct », « Films » et « Séries » : contenu d'une des playlists
 * visibles par le profil actif (sélecteur si plusieurs).
 */
export function PlaylistCatalogTab({ kind }: { kind: ContentKind }) {
  const profile = useActiveProfile();
  const { isTV } = useDeviceType();
  const [playlists, setPlaylists] = useState<Playlist[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | undefined>(lastSelected[kind]);
  /** Recherche rapide (onglet TV en direct uniquement). */
  const [liveQuery, setLiveQuery] = useState('');

  // Relu à chaque affichage : partage modifié, playlist ajoutée / supprimée.
  useFocusEffect(
    useCallback(() => {
      let active = true;
      void (async () => {
        const visible = await listPlaylists(profile.id);
        const withKind = await Promise.all(
          visible.map(async (p) => ((await getAvailableKinds(p).catch((): ContentKind[] => [])).includes(kind) ? p : null)),
        );
        const next = withKind.filter((p): p is Playlist => p !== null);
        if (!active) return;
        // Mêmes playlists : on garde les objets (pas de rechargement du catalogue).
        setPlaylists((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      })();
      return () => {
        active = false;
      };
    }, [profile.id, kind]),
  );

  const selected = playlists?.find((p) => p.id === selectedId) ?? playlists?.[0];

  useEffect(() => {
    if (selected) lastSelected[kind] = selected.id;
  }, [selected, kind]);

  if (playlists === null) {
    return (
      <Screen edges={TAB_EDGES}>
        {kind === 'live' ? (
          // Live : liste de chaînes (pas de cartes affiche), indicateur simple.
          <LoadingView label="Chargement des playlists…" />
        ) : (
          // Films / Séries : rangées d'affiches fantômes, même rendu que l'accueil.
          <HomeSkeletonLoader isTV={isTV} variant="catalog" label="Chargement de vos catalogues…" />
        )}
      </Screen>
    );
  }

  if (!selected) {
    return (
      <Screen edges={TAB_EDGES} contentStyle={styles.empty}>
        <Text style={styles.emptyTitle}>{CONTENT_KIND_LABELS[kind]}</Text>
        <Text style={styles.muted}>{EMPTY_MESSAGES[kind]}</Text>
        <Button label="＋ Ajouter une playlist" onPress={() => router.push('/playlist/add')} />
      </Screen>
    );
  }

  return (
    <Screen edges={TAB_EDGES} contentStyle={[styles.content, isTV && kind !== 'live' && styles.contentCompactTV]}>
      {/* Films / Séries sur TV : pas de grand titre (le rail indique l'onglet), place aux jaquettes. */}
      {kind === 'live' ? (
        <View style={styles.liveHeader}>
          {isTV ? <Text style={styles.tvTitle}>{CONTENT_KIND_LABELS[kind]}</Text> : null}
          <TextField
            label=""
            value={liveQuery}
            onChangeText={setLiveQuery}
            placeholder="🔍 Chaîne, catégorie ou programme en cours…"
            returnKeyType="search"
            autoCapitalize="none"
            clearButtonMode="while-editing"
            accessibilityLabel="Rechercher une chaîne, une catégorie ou un programme en cours"
            containerStyle={styles.liveSearch}
          />
          {liveQuery ? (
            <Focusable
              onPress={() => setLiveQuery('')}
              focusScale={1.05}
              accessibilityLabel="Effacer la recherche"
              style={styles.clear}
            >
              <Text style={styles.chipText}>✕</Text>
            </Focusable>
          ) : null}
        </View>
      ) : null}
      {playlists.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsList} contentContainerStyle={styles.chips}>
          {playlists.map((p) => {
            const active = p.id === selected.id;
            return (
              <Focusable
                key={p.id}
                onPress={() => setSelectedId(p.id)}
                focusScale={1.04}
                accessibilityState={{ selected: active }}
                accessibilityLabel={`Playlist ${p.name}`}
                style={[styles.chip, active && styles.chipActive]}
              >
                <Text style={styles.chipText} numberOfLines={1}>
                  📂 {p.name}
                </Text>
              </Focusable>
            );
          })}
        </ScrollView>
      ) : null}
      <View style={styles.fill}>
        {kind === 'live' && liveQuery.trim() ? (
          <LiveQuickSearch key={selected.id} playlist={selected} query={liveQuery} />
        ) : kind === 'live' ? (
          isTV ? (
            <LiveTvLayout key={selected.id} playlist={selected} />
          ) : (
            <LiveCategoryList key={selected.id} playlist={selected} />
          )
        ) : (
          <PosterBrowser key={`${selected.id}:${kind}`} playlist={selected} kind={kind} />
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: 10,
  },
  contentCompactTV: {
    gap: 8,
    paddingLeft: 20,
    paddingRight: 32,
    paddingVertical: 20,
  },
  fill: {
    flex: 1,
  },
  tvTitle: {
    color: colors.text,
    fontSize: 26,
    fontWeight: '900',
  },
  liveHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  liveSearch: {
    flex: 1,
  },
  clear: {
    width: 48,
    height: 48,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  chipsList: {
    flexGrow: 0,
  },
  chips: {
    gap: 8,
    paddingVertical: 4,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.surface,
    maxWidth: 260,
  },
  chipActive: {
    backgroundColor: colors.primary,
  },
  chipText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  empty: {
    gap: 14,
    alignItems: 'flex-start',
  },
  emptyTitle: {
    color: colors.text,
    fontSize: 24,
    fontWeight: '900',
  },
  muted: {
    color: colors.textMuted,
    fontSize: 15,
  },
});
