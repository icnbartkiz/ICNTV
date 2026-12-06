import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Image, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Focusable } from '@/components/Focusable';
import { LoadingView } from '@/components/StateViews';
import { TextField } from '@/components/TextField';
import { CHANNEL_ROW_HEIGHT, ChannelRow } from '@/components/live/ChannelRow';
import { nowBadge, playLiveMatch } from '@/components/live/LiveQuickSearch';
import {
  AI_GENRE_LABELS,
  contentTypeLabel,
  describeFilters,
  formatMinutes,
  isEmptyFilters,
  type AiContentType,
  type AiFilters,
} from '@/services/ai/aiFilters';
import { interpretQuery, type AiInterpretation } from '@/services/ai/aiSearchService';
import { applyAiFilters, wantsLive, type AiResults } from '@/services/ai/applyAiFilters';
import { getDetails, type DiscoveryItem } from '@/services/discovery';
import { loadLiveSchedules, type LiveSchedules } from '@/services/liveSearch';
import { formatRating, resolveRating } from '@/services/ratings';
import type { SearchSources } from '@/services/search';
import { getProgressMap } from '@/storage/progressRepository';
import { colors } from '@/theme';
import { openDetail, playNow } from '@/utils/discoveryNavigation';

export const AI_EXAMPLES = [
  'Un film d’action récent bien noté',
  'Une comédie familiale sans horreur',
  'Une chaîne de sport ou d’infos en direct',
  'Un film avec Denzel Washington',
];

const SECTION_LIMIT = 20;
const TYPE_CYCLE: AiContentType[] = ['all', 'movie', 'series', 'live'];

interface Chip {
  key: string;
  label: string;
  /** Action du bouton (retirer le critère, changer de type…). */
  onPress: () => void;
  removable: boolean;
}

interface AiSearchPanelProps {
  profileId: string;
  sources: SearchSources | null;
  isTV: boolean;
  /** Phrase lancée à l'ouverture (ex. depuis l'accueil). */
  initialQuery?: string;
}

/**
 * Recherche IA : phrase libre (clavier ou dictée vocale) → critères (Gemini,
 * sinon parseur local) → résultats dans les playlists autorisées du profil.
 * Les critères compris sont des puces modifiables ; lecture ou fiche en 1 clic.
 */
export function AiSearchPanel({ profileId, sources, isTV, initialQuery }: AiSearchPanelProps) {
  const [text, setText] = useState(initialQuery ?? '');
  const [busy, setBusy] = useState(false);
  const [interpretation, setInterpretation] = useState<AiInterpretation | null>(null);
  const [filters, setFilters] = useState<AiFilters | null>(null);
  /** Résultats, avec les entrées qui les ont produits (état « en cours » dérivé). */
  const [applied, setApplied] = useState<{
    filters: AiFilters;
    sources: SearchSources;
    schedules: LiveSchedules | null;
    results: AiResults;
  } | null>(null);
  const [loadedSchedules, setLoadedSchedules] = useState<{ sources: SearchSources; schedules: LiveSchedules } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const submit = useCallback(async (query: string) => {
    const q = query.trim();
    if (q.length < 3) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setText(q);
    setBusy(true);
    try {
      const result = await interpretQuery(q, controller.signal);
      if (controller.signal.aborted) return;
      setInterpretation(result);
      setFilters(result.filters);
    } catch {
      // Requête annulée par une nouvelle recherche.
    } finally {
      if (abortRef.current === controller) setBusy(false);
    }
  }, []);

  // Phrase reçue à l'ouverture (accueil « ✨ Recherche IA »).
  const initialDone = useRef(false);
  useEffect(() => {
    if (initialDone.current || !initialQuery?.trim()) return;
    initialDone.current = true;
    void submit(initialQuery);
  }, [initialQuery, submit]);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Guide TV : chargé seulement si la recherche concerne le direct.
  const needLive = !!filters && wantsLive(filters);
  const schedules = loadedSchedules && loadedSchedules.sources === sources ? loadedSchedules.schedules : null;
  const schedulesLoading = needLive && !!sources && !schedules;
  useEffect(() => {
    if (!needLive || !sources) return;
    let active = true;
    loadLiveSchedules(sources.channels)
      .catch(() => new Map() as LiveSchedules)
      .then((s) => active && setLoadedSchedules({ sources, schedules: s }));
    return () => {
      active = false;
    };
  }, [needLive, sources]);

  // Application des critères au catalogue autorisé.
  useEffect(() => {
    if (!filters || !sources) return;
    let active = true;
    applyAiFilters(sources.catalog, sources.channels, schedules, filters)
      .catch((): AiResults => ({ movies: [], series: [], channels: [] }))
      .then((r) => active && setApplied({ filters, sources, schedules, results: r }));
    return () => {
      active = false;
    };
  }, [filters, sources, schedules]);
  const results = applied && applied.filters === filters ? applied.results : null;
  const applying =
    !!filters && !!sources && (!applied || applied.filters !== filters || applied.sources !== sources || applied.schedules !== schedules);

  const update = (patch: Partial<AiFilters>) => setFilters((f) => (f ? { ...f, ...patch } : f));

  const chips: Chip[] = filters
    ? [
        {
          key: 'type',
          label: `🎯 ${contentTypeLabel(filters.contentType)}`,
          removable: false,
          onPress: () =>
            update({ contentType: TYPE_CYCLE[(TYPE_CYCLE.indexOf(filters.contentType) + 1) % TYPE_CYCLE.length] }),
        },
        ...filters.includeGenres.map((g) => ({
          key: `in:${g}`,
          label: `✓ ${AI_GENRE_LABELS[g]}`,
          removable: true,
          onPress: () => update({ includeGenres: filters.includeGenres.filter((x) => x !== g) }),
        })),
        ...filters.excludeGenres.map((g) => ({
          key: `out:${g}`,
          label: `🚫 Sans ${AI_GENRE_LABELS[g].toLowerCase()}`,
          removable: true,
          onPress: () => update({ excludeGenres: filters.excludeGenres.filter((x) => x !== g) }),
        })),
        ...(filters.actorName
          ? [{ key: 'actor', label: `🎭 ${filters.actorName}`, removable: true, onPress: () => update({ actorName: null }) }]
          : []),
        ...(filters.yearMin || filters.yearMax
          ? [
              {
                key: 'years',
                label: `📅 ${
                  filters.yearMin && filters.yearMax
                    ? filters.yearMin === filters.yearMax
                      ? filters.yearMin
                      : `${filters.yearMin}–${filters.yearMax}`
                    : filters.yearMin
                      ? `Depuis ${filters.yearMin}`
                      : `Jusqu'à ${filters.yearMax}`
                }`,
                removable: true,
                onPress: () => update({ yearMin: null, yearMax: null }),
              },
            ]
          : []),
        ...(filters.minRating
          ? [{ key: 'rating', label: `★ ≥ ${filters.minRating}/10`, removable: true, onPress: () => update({ minRating: null }) }]
          : []),
        ...(filters.maxDurationMinutes
          ? [
              {
                key: 'duration',
                label: `⏱ < ${formatMinutes(filters.maxDurationMinutes)}`,
                removable: true,
                onPress: () => update({ maxDurationMinutes: null }),
              },
            ]
          : []),
        ...filters.epgKeywords.map((k) => ({
          key: `epg:${k}`,
          label: `📡 ${k}`,
          removable: true,
          onPress: () => update({ epgKeywords: filters.epgKeywords.filter((x) => x !== k) }),
        })),
        ...filters.titleKeywords.map((k) => ({
          key: `title:${k}`,
          label: `🔤 « ${k} »`,
          removable: true,
          onPress: () => update({ titleKeywords: filters.titleKeywords.filter((x) => x !== k) }),
        })),
      ]
    : [];

  const play = async (d: DiscoveryItem) => {
    const progress = await getProgressMap(profileId).catch(() => ({}));
    const details = d.kind === 'series' ? await getDetails(d).catch(() => null) : null;
    playNow(d, details, progress);
  };

  const total = results ? results.movies.length + results.series.length + results.channels.length : 0;

  return (
    <View style={styles.root}>
      <TextField
        label=""
        value={text}
        onChangeText={setText}
        onSubmitEditing={() => void submit(text)}
        placeholder="✨ Décrivez ce que vous voulez regarder…"
        returnKeyType="search"
        autoCapitalize="sentences"
        autoCorrect
        hasTVPreferredFocus={isTV}
        accessibilityLabel="Recherche IA en langage naturel. Dictée vocale possible avec le micro du clavier ou de la télécommande."
      />
      <View style={styles.row}>
        <Focusable
          onPress={() => void submit(text)}
          disabled={busy || text.trim().length < 3}
          focusScale={1.04}
          accessibilityLabel="Lancer la recherche IA"
          style={[styles.action, styles.actionPrimary]}
        >
          <Text style={styles.actionText}>{busy ? '…' : '✨ Rechercher'}</Text>
        </Focusable>
        <Text style={styles.micHint} numberOfLines={2}>
          🎤 Dictée vocale : touche micro de la télécommande ou du clavier.
        </Text>
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        {!filters && !busy ? (
          <>
            <Text style={styles.label}>Exemples</Text>
            <View style={styles.chips}>
              {AI_EXAMPLES.map((example) => (
                <Focusable
                  key={example}
                  onPress={() => void submit(example)}
                  focusScale={1.04}
                  accessibilityLabel={`Exemple : ${example}`}
                  style={styles.example}
                >
                  <Text style={styles.exampleText}>« {example} »</Text>
                </Focusable>
              ))}
            </View>
          </>
        ) : null}

        {busy ? <LoadingView label="L’IA analyse votre demande…" /> : null}

        {filters && !busy ? (
          <>
            <View style={styles.summary}>
              <Text style={styles.summaryText}>
                {interpretation?.source === 'gemini' ? '✨ ' : '🧠 '}
                {filters.explanation || describeFilters(filters)}
              </Text>
              {interpretation?.source === 'local' ? (
                <Text style={styles.warning}>
                  Analyse hors-ligne (IA indisponible{interpretation.warning ? ` : ${interpretation.warning}` : ''}).
                </Text>
              ) : null}
            </View>
            <Text style={styles.label}>Critères compris · touchez une puce pour la retirer (🎯 change le type)</Text>
            <View style={styles.chips}>
              {chips.map((chip) => (
                <Focusable
                  key={chip.key}
                  onPress={chip.onPress}
                  focusScale={1.05}
                  accessibilityLabel={chip.removable ? `Retirer le critère ${chip.label}` : `Type : ${chip.label}, changer`}
                  style={[styles.chip, !chip.removable && styles.chipType]}
                >
                  <Text style={styles.chipText}>
                    {chip.label}
                    {chip.removable ? '  ✕' : '  ⇄'}
                  </Text>
                </Focusable>
              ))}
            </View>

            {!sources ? (
              <LoadingView label="Préparation du catalogue…" />
            ) : applying && !results ? (
              <LoadingView label="Recherche dans vos playlists…" />
            ) : results ? (
              <>
                {results.actorNotFound ? (
                  <Text style={styles.warning}>Aucun titre avec {filters.actorName} dans vos playlists.</Text>
                ) : null}
                {total === 0 ? (
                  <Text style={styles.muted}>
                    {isEmptyFilters(filters)
                      ? 'Aucun critère : reformulez votre demande.'
                      : 'Aucun résultat dans vos playlists. Retirez un critère pour élargir la recherche.'}
                  </Text>
                ) : null}

                {results.channels.length > 0 ? (
                  <Section title={`📺 Chaînes en direct (${results.channels.length})`}>
                    {schedulesLoading ? <Text style={styles.muted}>⏳ Chargement du guide TV…</Text> : null}
                    {results.channels.slice(0, SECTION_LIMIT).map((m) => (
                      <View key={m.key} style={styles.channel}>
                        <ChannelRow
                          playlist={m.playlist}
                          item={m.item}
                          favorite={false}
                          subtitle={m.categoryName || m.playlist.name}
                          badge={nowBadge(m)}
                          onPress={() => playLiveMatch(m)}
                        />
                      </View>
                    ))}
                  </Section>
                ) : null}
                {results.movies.length > 0 ? (
                  <Section title={`🎬 Films (${results.movies.length})`}>
                    {results.movies.slice(0, SECTION_LIMIT).map((d) => (
                      <MediaResult key={d.key} item={d} onPlay={() => void play(d)} />
                    ))}
                  </Section>
                ) : null}
                {results.series.length > 0 ? (
                  <Section title={`🎞️ Séries (${results.series.length})`}>
                    {results.series.slice(0, SECTION_LIMIT).map((d) => (
                      <MediaResult key={d.key} item={d} onPlay={() => void play(d)} />
                    ))}
                  </Section>
                ) : null}
                {applying ? <ActivityIndicator color={colors.focus} /> : null}
              </>
            ) : null}
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {children}
    </View>
  );
}

/** Ligne de résultat film / série : ▶ Lire (lecture immédiate) ou ℹ️ Fiche. */
function MediaResult({ item, onPlay }: { item: DiscoveryItem; onPlay: () => void }) {
  const rating = formatRating(resolveRating(item.key, item.rating));
  const meta = [item.year, rating, item.categoryName].filter(Boolean).join(' · ');
  return (
    <View style={styles.media}>
      {item.poster ? (
        <Image source={{ uri: item.poster }} style={styles.poster} resizeMode="cover" />
      ) : (
        <View style={[styles.poster, styles.posterEmpty]}>
          <Text style={styles.posterLetter}>{item.title.charAt(0).toUpperCase()}</Text>
        </View>
      )}
      <View style={styles.mediaTexts}>
        <Text style={styles.mediaTitle} numberOfLines={1}>
          {item.title}
        </Text>
        {meta ? (
          <Text style={styles.muted} numberOfLines={1}>
            {meta}
          </Text>
        ) : null}
        {item.genres.length > 0 ? (
          <Text style={styles.genres} numberOfLines={1}>
            {item.genres.slice(0, 3).join(' · ')}
          </Text>
        ) : null}
      </View>
      <Focusable onPress={onPlay} focusScale={1.06} accessibilityLabel={`Lire ${item.title}`} style={[styles.action, styles.actionPrimary]}>
        <Text style={styles.actionText}>▶ Lire</Text>
      </Focusable>
      <Focusable onPress={() => openDetail(item)} focusScale={1.06} accessibilityLabel={`Fiche de ${item.title}`} style={styles.action}>
        <Text style={styles.actionText}>ℹ️ Fiche</Text>
      </Focusable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    gap: 10,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  micHint: {
    flex: 1,
    color: colors.textMuted,
    fontSize: 13,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    gap: 12,
    paddingBottom: 32,
  },
  label: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '700',
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  example: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: colors.surface,
  },
  exampleText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  summary: {
    backgroundColor: 'rgba(79,70,229,0.18)',
    borderRadius: 12,
    padding: 12,
    gap: 4,
  },
  summaryText: {
    color: colors.text,
    fontSize: 15,
    lineHeight: 21,
  },
  warning: {
    color: colors.warning,
    fontSize: 13,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.surfaceAlt,
  },
  chipType: {
    backgroundColor: colors.primary,
  },
  chipText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  muted: {
    color: colors.textMuted,
    fontSize: 13,
  },
  section: {
    gap: 8,
  },
  sectionTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '800',
    marginTop: 4,
  },
  channel: {
    height: CHANNEL_ROW_HEIGHT,
  },
  media: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 8,
    borderRadius: 12,
    backgroundColor: colors.surface,
  },
  poster: {
    width: 48,
    height: 72,
    borderRadius: 6,
    flexShrink: 0,
  },
  posterEmpty: {
    backgroundColor: colors.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  posterLetter: {
    color: colors.textMuted,
    fontSize: 20,
    fontWeight: '800',
  },
  mediaTexts: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  mediaTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
  },
  genres: {
    color: colors.textMuted,
    fontSize: 12,
  },
  action: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceAlt,
  },
  actionPrimary: {
    backgroundColor: colors.primary,
  },
  actionText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
});
