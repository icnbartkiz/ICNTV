import { useEffect, useState, type ReactNode, type RefObject } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View, type TextInputInstance } from 'react-native';

import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';

import { Focusable } from '@/components/Focusable';
import { LoadingView } from '@/components/StateViews';
import { TextField } from '@/components/TextField';
import { VoiceSearchButton, type useVoiceDictation } from '@/components/search/VoiceSearchButton';
import { CHANNEL_ROW_HEIGHT, ChannelRow } from '@/components/live/ChannelRow';
import { nowBadge, playLiveMatch } from '@/components/live/LiveQuickSearch';
import {
  AI_GENRE_LABELS,
  contentTypeShortLabel,
  criteriaSummary,
  describeFilters,
  formatMinutes,
  isEmptyFilters,
  type AiContentType,
  type AiFilters,
} from '@/services/ai/aiFilters';
import {
  runAiSearch,
  setAiQuery,
  setAiResults,
  updateAiCriteria,
  useAiSearchStore,
  type AiStatus,
} from '@/services/ai/aiSearchStore';
import { removeTheme } from '@/services/ai/aiThemes';
import { LANGUAGE_LABELS } from '@/services/catalog/languageDetector';
import { applyAiFilters, wantsLive, type AiResults } from '@/services/ai/applyAiFilters';
import { getDetails, type DiscoveryItem } from '@/services/discovery';
import { sourcesLabel, type DedupedMedia } from '@/services/mediaDedup';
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
  'Un film historique qui parle de religion',
  'Des films récents en arabe',
];

const MAX_SHOWN_TERMS = 12;

/** « Réinitialiser les filtres » : tous les critères retirés, le type est conservé. */
const RESET_CRITERIA: Partial<AiFilters> = {
  includeGenres: [],
  excludeGenres: [],
  themes: [],
  searchTerms: [],
  tmdbKeywordQueries: [],
  actorName: null,
  yearMin: null,
  yearMax: null,
  minRating: null,
  maxDurationMinutes: null,
  language: null,
  epgKeywords: [],
  titleKeywords: [],
  explanation: '',
};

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
  /** Champ de saisie (focus impératif de la dictée vocale). */
  inputRef?: RefObject<TextInputInstance | null>;
  /** Dictée vocale de l'écran Recherche (bouton « 🎙️ Dictée vocale »). */
  voice?: ReturnType<typeof useVoiceDictation>;
}

/** Diagnostic du croisement TMDB (liste exacte des œuvres d'un thème). */
function tmdbLine(r: AiResults): string | null {
  const n = r.tmdbConfirmed ?? 0;
  const confirmed = `${n} titre${n > 1 ? 's' : ''} confirmé${n > 1 ? 's' : ''}`;
  switch (r.tmdb) {
    case 'keywords':
      return `🔗 TMDB : liste des œuvres du thème croisée avec vos playlists · ${confirmed}`;
    case 'genres':
      return n ? `🔗 TMDB : ${confirmed} par genre` : null;
    case 'no-key':
      return 'ℹ️ TMDB non configuré : correspondance sur titres, catégories et synopsis uniquement.';
    case 'unknown-keywords':
      return 'ℹ️ Thème inconnu de TMDB : correspondance sur titres, catégories et synopsis uniquement.';
    case 'unavailable':
      return '⚠️ TMDB injoignable : correspondance locale uniquement.';
    default:
      return null;
  }
}

/** Bandeau de diagnostic : appel en cours, mode utilisé, raison d'un repli, nombre de titres. */
function statusBanner(status: AiStatus, total: number | null, applying: boolean): { text: string; tone: 'info' | 'ok' | 'warn' } | null {
  if (status.phase === 'idle') return status.message ? { text: `ℹ️ ${status.message}`, tone: 'warn' } : null;
  if (status.phase === 'analyzing') {
    return {
      text: status.via === 'gemini' ? '⏳ Analyse IA en cours... (Gemini, jusqu’à ~20 s)' : '⏳ Analyse locale en cours (aucune clé IA configurée)…',
      tone: 'info',
    };
  }
  const count = applying || total === null ? 'filtrage en cours…' : `${total} titre${total > 1 ? 's' : ''} filtré${total > 1 ? 's' : ''}`;
  const time = `${(status.durationMs / 1000).toFixed(1)} s`;
  return status.source === 'gemini'
    ? { text: `✨ Traité par Gemini IA (${status.model ?? 'modèle inconnu'}, ${time}) · ${count}`, tone: 'ok' }
    : { text: `🧠 Traité par le moteur local · repli : ${status.reason ?? 'raison inconnue'} · ${count}`, tone: 'warn' };
}

/**
 * Recherche IA : phrase libre (clavier ou dictée vocale) → critères (Gemini,
 * sinon parseur local) → résultats dans les playlists autorisées du profil.
 * Tout l'état vit dans `aiSearchStore` : rien ici ne peut rebasculer l'écran
 * vers la recherche standard.
 */
export function AiSearchPanel({ profileId, sources, isTV, inputRef, voice }: AiSearchPanelProps) {
  const { aiQuery: text, aiCriteria: filters, aiStatus: status, aiResults } = useAiSearchStore();
  const busy = status.phase === 'analyzing';
  const submit = (query: string) => void runAiSearch(query);
  const [loadedSchedules, setLoadedSchedules] = useState<{ sources: SearchSources; schedules: LiveSchedules } | null>(null);
  /** Entrées du dernier calcul (pour savoir si les résultats affichés sont à jour). */
  const [appliedInputs, setAppliedInputs] = useState<{ sources: SearchSources; schedules: LiveSchedules | null } | null>(null);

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

  // Application des critères au catalogue autorisé (résultat conservé dans le store).
  useEffect(() => {
    if (!filters || !sources) return;
    let active = true;
    applyAiFilters(sources.catalog, sources.channels, schedules, filters)
      .catch((): AiResults => ({ movies: [], series: [], channels: [] }))
      .then((r) => {
        if (!active) return;
        setAiResults(filters, r);
        setAppliedInputs({ sources, schedules });
      });
    return () => {
      active = false;
    };
  }, [filters, sources, schedules]);
  const results = aiResults && aiResults.criteria === filters ? aiResults.results : null;
  const applying =
    !!filters &&
    !!sources &&
    (!results || (appliedInputs !== null && (appliedInputs.sources !== sources || appliedInputs.schedules !== schedules)));

  const update = updateAiCriteria;

  const chips: Chip[] = filters
    ? [
        {
          key: 'type',
          label: `🎯 ${contentTypeShortLabel(filters.contentType)}`,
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
        ...filters.themes.map((t) => ({
          key: `theme:${t}`,
          label: `💡 Thème : ${t}`,
          removable: true,
          onPress: () => update(removeTheme(filters, t)),
        })),
        ...filters.excludeGenres.map((g) => ({
          key: `out:${g}`,
          label: `🚫 Sans ${AI_GENRE_LABELS[g]}`,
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
        ...(filters.language
          ? [
              {
                key: 'language',
                label: `🗣 ${LANGUAGE_LABELS[filters.language]}`,
                removable: true,
                onPress: () => update({ language: null }),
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

  const total = results ? results.movies.length + results.series.length + results.channels.length : null;
  const banner = statusBanner(status, total, applying);

  return (
    <View style={styles.root}>
      <View style={[styles.inputRow, !isTV && styles.inputColumn]}>
        <TextField
          ref={inputRef}
          label=""
          value={text}
          onChangeText={setAiQuery}
          onSubmitEditing={(e) => {
            voice?.disarm();
            submit(e.nativeEvent.text ?? text);
          }}
          onEndEditing={(e) => voice?.onEndEditing(e.nativeEvent.text ?? text)}
          submitBehavior="blurAndSubmit"
          placeholder="✨ Décrivez ce que vous voulez regarder…"
          returnKeyType="search"
          enterKeyHint="search"
          autoCapitalize="sentences"
          autoCorrect
          hasTVPreferredFocus={isTV}
          containerStyle={isTV ? styles.inputFlex : undefined}
          accessibilityLabel="Recherche IA en langage naturel. Dictée vocale possible avec le micro du clavier ou de la télécommande."
        />
        {voice ? <VoiceSearchButton listening={voice.listening} onPress={voice.start} /> : null}
        <LaunchButton isTV={isTV} busy={busy} onPress={() => submit(text)} />
      </View>
      <Text style={styles.micHint}>🎙️ Dictée vocale : bouton ci-dessus ou touche micro de la télécommande.</Text>

      {banner ? (
        <View
          accessibilityLiveRegion="polite"
          style={[styles.banner, banner.tone === 'ok' ? styles.bannerOk : banner.tone === 'warn' ? styles.bannerWarn : styles.bannerInfo]}
        >
          <Text style={styles.bannerText}>{banner.text}</Text>
        </View>
      ) : null}

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <Text style={styles.label}>Exemples</Text>
        <View style={styles.chips}>
          {AI_EXAMPLES.map((example) => (
            <Focusable
              key={example}
              onPress={() => submit(example)}
              focusScale={1.04}
              accessibilityLabel={`Exemple : ${example}`}
              style={styles.example}
            >
              <Text style={styles.exampleText}>« {example} »</Text>
            </Focusable>
          ))}
        </View>

        {busy ? <LoadingView label={status.via === 'gemini' ? 'Analyse IA en cours...' : 'Analyse locale…'} /> : null}

        {filters && !busy ? (
          <>
            <View style={styles.summary}>
              <Text style={styles.summaryText}>
                {status.phase === 'done' && status.source === 'gemini' ? '✨ ' : '🧠 '}
                {filters.explanation || describeFilters(filters)}
              </Text>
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
            {filters.searchTerms.length > 0 ? (
              <Text style={styles.muted} numberOfLines={2}>
                🔎 Mots-clés : {filters.searchTerms.slice(0, MAX_SHOWN_TERMS).join(', ')}
                {filters.searchTerms.length > MAX_SHOWN_TERMS ? '…' : ''}
              </Text>
            ) : null}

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
                  <View style={styles.empty}>
                    <Text style={styles.emptyText}>
                      {isEmptyFilters(filters)
                        ? 'Aucun critère : reformulez votre demande.'
                        : `Aucun titre ne correspond à tous ces filtres : ${criteriaSummary(filters)}`}
                    </Text>
                    {!isEmptyFilters(filters) ? (
                      <>
                        <Text style={styles.muted}>Retirez une puce ci-dessus, ou repartez de zéro :</Text>
                        <Focusable
                          onPress={() => update(RESET_CRITERIA)}
                          focusScale={1.05}
                          accessibilityLabel="Réinitialiser les filtres"
                          style={[styles.chip, styles.chipType]}
                        >
                          <Text style={styles.chipText}>↺ Réinitialiser les filtres</Text>
                        </Focusable>
                      </>
                    ) : null}
                  </View>
                ) : null}
                {tmdbLine(results) ? <Text style={styles.muted}>{tmdbLine(results)}</Text> : null}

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

/**
 * Bouton « Lancer la recherche IA » : dégradé violet, bordure lumineuse fine,
 * coins de 14 px, indicateur de chargement intégré.
 * - Mobile : AUCUNE ombre (`elevation` dessinait un rectangle sous les coins
 *   arrondis sur Android) ; le conteneur arrondi coupe dégradé et ripple.
 * - TV : `Focusable` dont le halo par défaut (ombre + elevation) est remplacé
 *   par une bordure blanche nette, sans déformation au zoom.
 */
function LaunchButton({ isTV, busy, onPress }: { isTV: boolean; busy: boolean; onPress: () => void }) {
  const content = (
    <>
      <LinearGradient
        colors={LAUNCH_GRADIENT}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.launchGradient}
        pointerEvents="none"
      />
      <View style={styles.launchContent}>
        {busy ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Text style={styles.launchIcon}>✨</Text>}
        <Text style={styles.launchText} numberOfLines={1}>
          {busy ? 'Analyse IA en cours...' : 'Recherche IA'}
        </Text>
      </View>
    </>
  );
  if (isTV || Platform.isTV) {
    return (
      <Focusable
        // Jamais `disabled` pendant l'analyse : le focus resterait perdu (saut vers « Accueil »).
        onPress={() => {
          if (busy) return;
          onPress();
        }}
        focusScale={1.04}
        accessibilityLabel="Lancer la recherche IA"
        accessibilityState={{ busy }}
        style={[styles.launchBox, styles.launchTv]}
        focusedStyle={styles.launchTvFocused}
      >
        {content}
      </Focusable>
    );
  }
  return (
    <View style={styles.launchBox}>
      <Pressable
        onPress={onPress}
        disabled={busy}
        accessibilityRole="button"
        accessibilityLabel="Lancer la recherche IA"
        accessibilityState={{ busy, disabled: busy }}
        android_ripple={{ color: 'rgba(255,255,255,0.22)', foreground: true }}
        style={({ pressed }) => [styles.launchPressable, pressed && Platform.OS === 'ios' && styles.launchPressed]}
      >
        {content}
      </Pressable>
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
function MediaResult({ item, onPlay }: { item: DedupedMedia; onPlay: () => void }) {
  const rating = formatRating(resolveRating(item.key, item.rating));
  const meta = [item.year, rating, item.categoryName, sourcesLabel(item)].filter(Boolean).join(' · ');
  return (
    <View style={styles.media}>
      {item.poster ? (
        <Image
          source={item.poster}
          style={styles.poster}
          contentFit="cover"
          recyclingKey={item.key}
          cachePolicy="memory-disk"
          transition={120}
        />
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

const LAUNCH_RADIUS = 14;
const LAUNCH_GRADIENT = ['#6C47FF', '#7C3AED'] as const;
const LAUNCH_BORDER = 'rgba(167, 139, 250, 0.55)';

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
    color: colors.textMuted,
    fontSize: 13,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  inputColumn: {
    flexDirection: 'column',
    alignItems: 'stretch',
  },
  inputFlex: {
    flex: 1,
  },
  /** Conteneur arrondi : coupe dégradé et ripple ; aucune ombre ni elevation. */
  launchBox: {
    minHeight: 50,
    borderRadius: LAUNCH_RADIUS,
    borderWidth: 1,
    borderColor: LAUNCH_BORDER,
    overflow: 'hidden',
    backgroundColor: '#6C47FF',
  },
  launchPressable: {
    minHeight: 48,
    justifyContent: 'center',
  },
  launchPressed: {
    opacity: 0.85,
  },
  launchGradient: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  launchContent: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingHorizontal: 22,
    minHeight: 48,
  },
  launchIcon: {
    fontSize: 18,
    color: '#FFFFFF',
  },
  /** TV : bordure de 2 px constante (pas de saut de mise en page au focus). */
  launchTv: {
    borderWidth: 2,
    justifyContent: 'center',
  },
  launchTvFocused: {
    borderColor: '#FFFFFF',
    shadowOpacity: 0,
    elevation: 0,
  },
  empty: {
    gap: 4,
    padding: 12,
    borderRadius: 12,
    backgroundColor: colors.surface,
  },
  emptyText: {
    color: colors.text,
    fontSize: 15,
    lineHeight: 21,
    fontWeight: '600',
  },
  launchText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: 0.2,
  },
  banner: {
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
  },
  bannerInfo: {
    backgroundColor: 'rgba(79,70,229,0.18)',
    borderColor: colors.primary,
  },
  bannerOk: {
    backgroundColor: 'rgba(16,185,129,0.15)',
    borderColor: colors.success,
  },
  bannerWarn: {
    backgroundColor: 'rgba(245,158,11,0.15)',
    borderColor: colors.warning,
  },
  bannerText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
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
