import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View, type TextInputInstance } from 'react-native';
import { router, useFocusEffect, useIsFocused, useLocalSearchParams } from 'expo-router';

import { Screen, TAB_EDGES } from '@/components/Screen';
import { SegmentedTabs } from '@/components/SegmentedTabs';
import { LoadingView } from '@/components/StateViews';
import { MediaRow, type RowCard } from '@/components/home/MediaRow';
import { AiSearchPanel } from '@/components/search/AiSearchPanel';
import { openQuickListMenu } from '@/components/media/QuickListMenu';
import { SearchInputBar } from '@/components/search/SearchInputBar';
import { useVoiceDictation } from '@/components/search/VoiceSearchButton';
import { FilterChipRow, LANGUAGE_OPTIONS, type ChipOption } from '@/components/search/FilterChipRow';
import { Focusable } from '@/components/Focusable';
import { KeyboardSafeContainer } from '@/components/ui/KeyboardSafeContainer';
import { runAiSearch, setAiQuery, setSearchMode, useAiSearchStore, type SearchMode } from '@/services/ai/aiSearchStore';
import { setAiCategoryNames } from '@/services/ai/aiSearchService';
import { useVoiceKey } from '@/services/voiceSearch';
import { PeopleRow } from '@/components/search/PeopleRow';
import { useActiveProfile } from '@/context/ProfileContext';
import { useStableCallback } from '@/hooks/useStableCallback';
import { useDeviceType } from '@/hooks/useDeviceType';
import { sourcesLabel, type DedupedMedia } from '@/services/mediaDedup';
import { hasTmdbKey, searchTmdbPeople, tmdbImage, type TmdbPersonHit } from '@/services/metadata/tmdb';
import { resolveRating } from '@/services/ratings';
import {
  hasSearchFilters,
  loadSearchSources,
  NO_SEARCH_FILTERS,
  searchAll,
  type SearchFilters,
  type SearchSources,
  type SearchType,
} from '@/services/search';
import { colors } from '@/theme';
import { openDetail } from '@/utils/discoveryNavigation';
import { openPlayer } from '@/utils/navigation';

const MODE_OPTIONS: { value: SearchMode; label: string }[] = [
  { value: 'standard', label: '🔍 Recherche' },
  { value: 'ai', label: '✨ Recherche IA' },
];

const TYPE_OPTIONS: ChipOption<SearchType>[] = [
  { value: 'all', label: 'Tout' },
  { value: 'movie', label: '🎬 Films' },
  { value: 'series', label: '🎞️ Séries' },
  { value: 'live', label: '📺 Chaînes' },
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
  const { searchMode: mode, aiQuery, aiStatus } = useAiSearchStore();
  const aiBusy = aiStatus.phase === 'analyzing';
  // Ouverture depuis l'accueil (`?mode=ai`, phrase optionnelle `q`).
  useEffect(() => {
    if (params.mode !== 'ai') return;
    setSearchMode('ai');
    if (params.q?.trim()) void runAiSearch(params.q);
  }, [params.mode, params.q]);
  // Texte déjà « posé » par `SearchInputBar` (250 ms sans frappe) : aucun recalcul à chaque touche.
  const [query, setQuery] = useState('');

  // Dictée vocale : bouton « 🎙️ Dictée vocale » ou touche micro / recherche de la télécommande
  // (capturée tant que l'écran est affiché, l'assistant global Android TV ne s'ouvre pas).
  const searchInputRef = useRef<TextInputInstance>(null);
  const voice = useVoiceDictation({
    inputRef: searchInputRef,
    clear: () => (mode === 'ai' ? setAiQuery('') : setQuery('')),
  });
  const screenFocused = useIsFocused();
  useVoiceKey(screenFocused, voice.start);
  // Callbacks d'identité stable : `SearchInputBar` (React.memo) n'est redessinée que par ses vraies données.
  const onVoicePress = useStableCallback(() => voice.start());
  const onVoiceEndEditing = useStableCallback((text: string) => voice.onEndEditing(text));
  const onVoiceDisarm = useStableCallback(() => voice.disarm());
  const submitAi = useStableCallback((text: string) => void runAiSearch(text));
  const deferredQuery = query;
  const [filters, setFilters] = useState<SearchFilters>(NO_SEARCH_FILTERS);
  const filtered = hasSearchFilters(filters);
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

  // Noms de catégories du catalogue autorisé : envoyés (60 au plus) à Gemini avec la phrase.
  useEffect(() => {
    if (!sources) return;
    setAiCategoryNames([...sources.channels.map((c) => c.categoryName), ...sources.catalog.items.map((i) => i.categoryName)]);
  }, [sources]);

  // Filtres en ET (type + langue) appliqués AVANT le classement : aucun résultat hors filtre.
  const results = useMemo(
    () => (sources ? searchAll(sources, deferredQuery, 40, filters) : null),
    [sources, deferredQuery, filters],
  );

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
  // Personnes : sans objet quand un filtre (type, langue) restreint les résultats.
  const wantPeople = tmdb && peopleQuery.length >= 2 && !filtered;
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

  // Cartes recalculées seulement quand les résultats changent (pas à chaque frappe).
  const sections = useMemo(() => buildSections(results), [results]);

  const searching = deferredQuery.trim().length >= 2 || filtered;

  return (
    <Screen edges={TAB_EDGES}>
      <KeyboardSafeContainer scroll={false} contentContainerStyle={styles.content}>
      {isTV ? <Text style={styles.tvTitle}>Recherche</Text> : null}
      <SegmentedTabs options={MODE_OPTIONS} value={mode} onChange={setSearchMode} changeOnFocus={false} />
      <SearchInputBar
        // Un champ par mode : chaque brouillon garde son texte et son focus initial.
        key={mode}
        mode={mode}
        isTV={isTV}
        value={mode === 'ai' ? aiQuery : query}
        onCommit={mode === 'ai' ? setAiQuery : setQuery}
        onSubmit={mode === 'ai' ? submitAi : undefined}
        busy={mode === 'ai' && aiBusy}
        inputRef={searchInputRef}
        listening={voice.listening}
        onVoicePress={onVoicePress}
        onVoiceEndEditing={onVoiceEndEditing}
        onVoiceDisarm={onVoiceDisarm}
      />
      {mode === 'ai' ? (
        <AiSearchPanel profileId={profile.id} sources={sources} />
      ) : (
        <>
        <FilterChipRow label="Type" options={TYPE_OPTIONS} value={filters.type} onChange={(type) => setFilters((f) => ({ ...f, type }))} />
        <FilterChipRow
          label="Langue"
          options={LANGUAGE_OPTIONS}
          value={filters.language}
          onChange={(language) => setFilters((f) => ({ ...f, language }))}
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
          ) : filtered ? (
            <View style={styles.empty}>
              <Text style={styles.hint}>Aucun titre ne correspond à tous ces filtres.</Text>
              <Focusable
                onPress={() => setFilters(NO_SEARCH_FILTERS)}
                focusScale={1.05}
                accessibilityLabel="Réinitialiser les filtres"
                style={styles.resetButton}
              >
                <Text style={styles.resetText}>↺ Réinitialiser les filtres</Text>
              </Focusable>
            </View>
          ) : (
          <Text style={styles.hint}>Aucun résultat pour « {deferredQuery.trim()} ».</Text>
          )
        ) : (
          <ScrollView style={styles.results} contentContainerStyle={styles.resultsContent} keyboardShouldPersistTaps="handled">
            {sections.map((s) => (
              <View key={s.key} style={isTV ? styles.sectionTV : undefined}>
                <MediaRow rowKey={s.key} title={s.title} cards={s.cards} variant={s.variant} isTV={isTV} />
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
      </KeyboardSafeContainer>
    </Screen>
  );
}

const mediaCard = (d: DedupedMedia): RowCard => ({
  key: d.key,
  title: d.title,
  subtitle: [d.year, d.categoryName, sourcesLabel(d)].filter(Boolean).join(' · '),
  image: d.poster,
  rating: resolveRating(d.key, d.rating),
  onPress: () => openDetail(d),
  // Appui long : ❤️ Favoris / 🔖 À regarder plus tard sans ouvrir la fiche.
  onLongPress: () => openQuickListMenu({ playlistId: d.playlist.id, item: d.item, categoryName: d.categoryName }, d.title),
});

type Section = { key: string; title: string; variant: 'poster' | 'landscape'; cards: RowCard[] };

function buildSections(results: ReturnType<typeof searchAll> | null): Section[] {
  return results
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
        {
          key: 'plot',
          title: `📖 Trouvé dans le synopsis (${results.plot?.length ?? 0})`,
          variant: 'poster',
          cards: (results.plot ?? []).map(mediaCard),
        },
      ] satisfies Section[]).filter((s) => s.cards.length > 0)
    : [];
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
  empty: {
    gap: 12,
    alignItems: 'flex-start',
  },
  resetButton: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 999,
    backgroundColor: colors.primary,
  },
  resetText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '800',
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
