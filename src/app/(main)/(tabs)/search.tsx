import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';

import { Screen, TAB_EDGES } from '@/components/Screen';
import { SegmentedTabs } from '@/components/SegmentedTabs';
import { LoadingView } from '@/components/StateViews';
import { TextField } from '@/components/TextField';
import { MediaRow, type RowCard } from '@/components/home/MediaRow';
import { AiSearchPanel } from '@/components/search/AiSearchPanel';
import { runAiSearch, setSearchMode, useAiSearchStore, type SearchMode } from '@/services/ai/aiSearchStore';
import { PeopleRow } from '@/components/search/PeopleRow';
import { useActiveProfile } from '@/context/ProfileContext';
import { useDeviceType } from '@/hooks/useDeviceType';
import { sourcesLabel, type DedupedMedia } from '@/services/mediaDedup';
import { hasTmdbKey, searchTmdbPeople, tmdbImage, type TmdbPersonHit } from '@/services/metadata/tmdb';
import { resolveRating } from '@/services/ratings';
import { loadSearchSources, searchAll, type SearchSources } from '@/services/search';
import { colors } from '@/theme';
import { openDetail } from '@/utils/discoveryNavigation';
import { openPlayer } from '@/utils/navigation';

const MODE_OPTIONS: { value: SearchMode; label: string }[] = [
  { value: 'standard', label: '🔍 Recherche' },
  { value: 'ai', label: '✨ Recherche IA' },
];

const PEOPLE_DEBOUNCE_MS = 300;
const MAX_PEOPLE = 12;

/**
 * Recherche globale en direct dans les chaînes TV, les films et les séries de
 * toutes les playlists accessibles au profil (catégories verrouillées exclues).
 */
export default function SearchScreen() {
  const profile = useActiveProfile();
  const { isTV } = useDeviceType();
  const params = useLocalSearchParams<{ mode?: string; q?: string }>();
  // Mode verrouillé dans un store dédié : seul un appui sur un onglet le change.
  const { searchMode: mode } = useAiSearchStore();
  // Ouverture depuis l'accueil (`?mode=ai`, phrase optionnelle `q`).
  useEffect(() => {
    if (params.mode !== 'ai') return;
    setSearchMode('ai');
    if (params.q?.trim()) void runAiSearch(params.q);
  }, [params.mode, params.q]);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [sources, setSources] = useState<SearchSources | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Relu à chaque affichage (playlists partagées / verrous modifiés entre-temps).
  useFocusEffect(
    useCallback(() => {
      let active = true;
      loadSearchSources(profile.id)
        .then((s) => {
          if (!active) return;
          setSources((prev) => (prev?.catalog.signature === s.catalog.signature && prev.channels.length === s.channels.length ? prev : s));
          setError(null);
        })
        .catch((e: unknown) => active && setError(e instanceof Error ? e.message : 'Recherche indisponible.'));
      return () => {
        active = false;
      };
    }, [profile.id]),
  );

  const results = useMemo(() => (sources ? searchAll(sources, deferredQuery) : null), [sources, deferredQuery]);

  // Acteurs & réalisateurs (TMDB /search/person), en parallèle des résultats locaux.
  const [tmdb, setTmdb] = useState(false);
  useEffect(() => {
    let active = true;
    void hasTmdbKey().then((v) => active && setTmdb(v));
    return () => {
      active = false;
    };
  }, []);
  const peopleQuery = deferredQuery.trim();
  const wantPeople = tmdb && peopleQuery.length >= 2;
  const [peopleResponse, setPeopleResponse] = useState<{ query: string; people: TmdbPersonHit[] } | null>(null);
  useEffect(() => {
    if (!wantPeople) return;
    let active = true;
    const timer = setTimeout(() => {
      searchTmdbPeople(peopleQuery, MAX_PEOPLE)
        .then((people) => active && setPeopleResponse({ query: peopleQuery, people }))
        .catch(() => active && setPeopleResponse({ query: peopleQuery, people: [] }));
    }, PEOPLE_DEBOUNCE_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [peopleQuery, wantPeople]);
  const people = wantPeople && peopleResponse?.query === peopleQuery ? peopleResponse.people : [];
  const peopleLoading = wantPeople && peopleResponse?.query !== peopleQuery;

  /** Fiche acteur : biographie + filmographie croisée avec toutes les playlists du profil. */
  const openPerson = (person: TmdbPersonHit) =>
    router.push({
      pathname: '/playlist/[playlistId]/actor',
      params: {
        playlistId: 'all',
        name: person.name,
        tmdbId: String(person.id),
        photo: tmdbImage(person.profile_path, 'w342') ?? '',
      },
    });

  const mediaCard = (d: DedupedMedia): RowCard => ({
    key: d.key,
    title: d.title,
    subtitle: [d.year, d.categoryName, sourcesLabel(d)].filter(Boolean).join(' · '),
    image: d.poster,
    rating: resolveRating(d.key, d.rating),
    onPress: () => openDetail(d),
  });

  type Section = { key: string; title: string; variant: 'poster' | 'landscape'; cards: RowCard[] };
  const sections: Section[] = results
    ? ([
        {
          key: 'channels',
          title: `📺 Chaînes (${results.channels.length})`,
          variant: 'landscape',
          cards: results.channels.map((c) => ({
            key: c.key,
            title: c.item.name,
            subtitle: c.categoryName || c.playlist.name,
            image: c.item.logo,
            imageFit: 'contain' as const,
            onPress: () =>
              openPlayer({
                playlistId: c.playlist.id,
                kind: 'live',
                itemId: c.item.id,
                categoryId: c.item.categoryId,
                categoryName: c.categoryName,
                title: c.item.name,
                logo: c.item.logo,
              }),
          })),
        },
        { key: 'movies', title: `🎬 Films (${results.movies.length})`, variant: 'poster', cards: results.movies.map(mediaCard) },
        { key: 'series', title: `🎞️ Séries (${results.series.length})`, variant: 'poster', cards: results.series.map(mediaCard) },
      ] satisfies Section[]).filter((s) => s.cards.length > 0)
    : [];

  const searching = deferredQuery.trim().length >= 2;

  return (
    <Screen edges={TAB_EDGES} contentStyle={styles.content}>
      {isTV ? <Text style={styles.tvTitle}>Recherche</Text> : null}
      <SegmentedTabs options={MODE_OPTIONS} value={mode} onChange={setSearchMode} changeOnFocus={false} />
      {mode === 'ai' ? (
        <AiSearchPanel profileId={profile.id} sources={sources} isTV={isTV} />
      ) : (
        <>
        <TextField
          label=""
          value={query}
          onChangeText={setQuery}
          placeholder="🔍 Chaîne, film ou série…"
          autoFocus={!isTV}
          hasTVPreferredFocus={isTV}
          returnKeyType="search"
          autoCapitalize="none"
          accessibilityLabel="Rechercher dans les chaînes, films et séries"
        />
        {error ? (
          <Text style={styles.error}>⚠️ {error}</Text>
        ) : !sources ? (
          <LoadingView label="Préparation de la recherche…" />
        ) : !searching ? (
          <Text style={styles.hint}>
            Tapez au moins 2 lettres : la recherche couvre {sources.channels.length.toLocaleString('fr-FR')} chaînes et{' '}
            {sources.catalog.items.length.toLocaleString('fr-FR')} films et séries de vos playlists.
          </Text>
        ) : sections.length === 0 && people.length === 0 ? (
          peopleLoading ? (
            <LoadingView label="Recherche des acteurs…" />
          ) : (
          <Text style={styles.hint}>Aucun résultat pour « {deferredQuery.trim()} ».</Text>
          )
        ) : (
          <ScrollView style={styles.results} contentContainerStyle={styles.resultsContent} keyboardShouldPersistTaps="handled">
            {sections.map((s) => (
              <View key={s.key} style={isTV ? styles.sectionTV : undefined}>
                <MediaRow title={s.title} cards={s.cards} variant={s.variant} isTV={isTV} />
              </View>
            ))}
            {people.length > 0 ? (
              <View style={isTV ? styles.sectionTV : undefined}>
                <PeopleRow
                  title={`🎭 Acteurs & Réalisateurs (${people.length})`}
                  people={people}
                  isTV={isTV}
                  onPress={openPerson}
                />
              </View>
            ) : null}
          </ScrollView>
        )}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: 12,
  },
  tvTitle: {
    color: colors.text,
    fontSize: 26,
    fontWeight: '900',
  },
  results: {
    flex: 1,
    // Les lignes ont leur propre marge horizontale.
    marginHorizontal: -16,
  },
  resultsContent: {
    gap: 16,
    paddingBottom: 24,
  },
  sectionTV: {
    marginHorizontal: -48,
  },
  hint: {
    color: colors.textMuted,
    fontSize: 15,
    lineHeight: 21,
  },
  error: {
    color: colors.danger,
    fontSize: 15,
  },
});
