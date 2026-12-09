import { useMemo, useRef, useState } from 'react';
import { Animated, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';

import { Button } from '@/components/Button';
import { Focusable } from '@/components/Focusable';
import { ActorPicker } from '@/components/home/ActorPicker';
import { TextField } from '@/components/TextField';
import { TrailerModal } from '@/components/media/TrailerModal';
import { useTrailer } from '@/hooks/useTrailer';
import { useDeviceType } from '@/hooks/useDeviceType';
import {
  countSurpriseMatches,
  EXCLUDED_GENRE_LABELS,
  MOOD_LABELS,
  PERIOD_LABELS,
  pickSuggestion,
  randomTitles,
  type DiscoveryCatalog,
  type DiscoveryItem,
  type ExcludedGenre,
  type Mood,
  type Period,
  type Suggestion,
  type SurpriseFilters,
} from '@/services/discovery';
import type { AiFilters, AiGenre } from '@/services/ai/aiFilters';
import { parseNaturalQuery } from '@/services/ai/localNlpParser';
import { CONTENT_LANGUAGES, LANGUAGE_LABELS, LANGUAGE_NAMES, type ContentLanguage } from '@/services/catalog/languageDetector';
import type { ProgressMap } from '@/storage/progressRepository';
import { colors } from '@/theme';
import { formatDuration } from '@/utils/mediaTitle';

interface SurpriseModalProps {
  visible: boolean;
  catalog: DiscoveryCatalog | null;
  trending: DiscoveryItem[];
  progress: ProgressMap;
  onClose: () => void;
  onLaunch: (suggestion: Suggestion) => void;
  onOpenDetail: (item: DiscoveryItem) => void;
}

type Step = 'filters' | 'drawing' | 'result' | 'empty';

const FORMAT_OPTIONS: { value: SurpriseFilters['format']; label: string }[] = [
  { value: 'vod', label: '🎬 Film' },
  { value: 'series', label: '📺 Série' },
  { value: 'any', label: 'Les deux' },
];

const MOODS = Object.keys(MOOD_LABELS) as Mood[];

const FORMAT_SUMMARY: Record<SurpriseFilters['format'], string> = {
  vod: 'Films',
  series: 'Séries',
  any: 'Films et séries',
};

const DURATION_OPTIONS: { value: SurpriseFilters['duration']; label: string }[] = [
  { value: 'short', label: 'Moins de 1h45 (soirée rapide)' },
  { value: 'standard', label: 'Standard (~2h)' },
  { value: 'any', label: 'Peu importe' },
];

const PERIOD_OPTIONS = (Object.keys(PERIOD_LABELS) as Period[]).map((p) => ({ value: p, label: PERIOD_LABELS[p] }));
const EXCLUDABLE: ExcludedGenre[] = ['horror', 'thriller'];
const EXCLUDE_SHORT: Record<ExcludedGenre, string> = { horror: 'Sans horreur', thriller: 'Sans thriller' };

const DEFAULT_FILTERS: SurpriseFilters = {
  format: 'vod',
  moods: [],
  moodMatch: 'all',
  period: 'any',
  excluded: [],
  person: null,
  duration: 'any',
  language: null,
};

type LanguageChoice = ContentLanguage | 'any';
const LANGUAGE_CHOICES: { value: LanguageChoice; label: string }[] = [
  { value: 'any', label: 'Toutes' },
  ...CONTENT_LANGUAGES.map((l) => ({ value: l, label: LANGUAGE_LABELS[l] })),
];

/** Genres compris dans une phrase -> ambiances de « Surprends-moi ». */
const GENRE_TO_MOOD: Partial<Record<AiGenre, Mood>> = {
  action: 'action',
  adventure: 'action',
  thriller: 'action',
  crime: 'action',
  war: 'action',
  western: 'action',
  mystery: 'action',
  comedy: 'comedy',
  scifi: 'scifi',
  fantasy: 'scifi',
  horror: 'scifi',
  drama: 'drama',
  romance: 'drama',
  history: 'drama',
  family: 'family',
  kids: 'family',
  animation: 'family',
  documentary: 'documentary',
};

function periodOf(f: AiFilters): Period {
  if (f.yearMax && f.yearMax <= 1999) return 'classic';
  if (f.yearMin && f.yearMin >= 2024) return 'new';
  if (f.yearMin && f.yearMin >= 2020) return 'recent';
  if (f.yearMin === 2010 && f.yearMax === 2019) return '2010s';
  if (f.yearMin === 2000 && f.yearMax === 2009) return '2000s';
  return 'any';
}

/** « Surprends-moi avec un film en arabe » -> filtres (analyse locale, instantanée). */
function filtersFromPrompt(prompt: string, current: SurpriseFilters): SurpriseFilters {
  const f = parseNaturalQuery(prompt);
  const moods = [...new Set(f.includeGenres.map((g) => GENRE_TO_MOOD[g]).filter((m): m is Mood => !!m))];
  const excluded = f.excludeGenres.filter((g): g is ExcludedGenre => g === 'horror' || g === 'thriller');
  return {
    ...current,
    format: f.contentType === 'movie' ? 'vod' : f.contentType === 'series' ? 'series' : current.format,
    language: f.language ?? current.language,
    moods: moods.length ? moods : current.moods,
    moodMatch: 'all',
    period: periodOf(f) === 'any' ? current.period : periodOf(f),
    excluded: excluded.length ? excluded : current.excluded,
  };
}
const SHUFFLE_TICK_MS = 85;
/** Durée minimale du « tirage au sort », même si la réponse est instantanée. */
const MIN_DRAW_MS = 900;

/** « Qu'est-ce qu'on regarde ce soir ? » : 3 filtres, tirage animé, lancement immédiat. */
export function SurpriseModal({
  visible,
  catalog,
  trending,
  progress,
  onClose,
  onLaunch,
  onOpenDetail,
}: SurpriseModalProps) {
  const { isTV } = useDeviceType();
  const [step, setStep] = useState<Step>('filters');
  const [filters, setFilters] = useState<SurpriseFilters>(DEFAULT_FILTERS);
  const [prompt, setPrompt] = useState('');
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [shuffle, setShuffle] = useState<DiscoveryItem | null>(null);
  const [trailer, setTrailer] = useState<string | null>(null);
  const proposed = useRef(new Set<string>());
  const drawId = useRef(0);
  const [reveal] = useState(() => new Animated.Value(0));

  // Monté uniquement à l'ouverture (voir l'accueil) : chaque ouverture repart des filtres.
  const close = () => {
    drawId.current += 1; // ignore un tirage encore en cours
    onClose();
  };

  const draw = async (current: SurpriseFilters) => {
    if (!catalog) return;
    const id = ++drawId.current;
    setStep('drawing');
    reveal.setValue(0);

    // Animation « machine à sous » pendant la recherche.
    const pool = randomTitles(catalog, 40);
    let tick = 0;
    const timer = setInterval(() => {
      tick += 1;
      setShuffle(pool[tick % Math.max(1, pool.length)] ?? null);
    }, SHUFFLE_TICK_MS);

    const [result] = await Promise.all([
      pickSuggestion(catalog, current, progress, proposed.current, trending).catch(() => null),
      new Promise((resolve) => setTimeout(resolve, MIN_DRAW_MS)),
    ]);
    clearInterval(timer);
    if (id !== drawId.current) return; // modale fermée ou nouveau tirage entre-temps

    if (!result) {
      setStep('empty');
      return;
    }
    proposed.current.add(result.item.key);
    setSuggestion(result);
    setStep('result');
    Animated.spring(reveal, { toValue: 1, friction: 7, tension: 70, useNativeDriver: true }).start();
  };

  const item = suggestion?.item;
  const trailerInfo = useTrailer(item);

  // Compteur en temps réel (format + genres ; la durée se vérifie au tirage).
  const matchCount = useMemo(
    () => (catalog ? countSurpriseMatches(catalog, filters, progress, trending) : null),
    [catalog, filters, progress, trending],
  );

  const toggleMood = (mood: Mood) =>
    setFilters((f) => ({
      ...f,
      moods: f.moods.includes(mood) ? f.moods.filter((m) => m !== mood) : [...f.moods, mood],
    }));
  const resetMoods = () => setFilters((f) => ({ ...f, moods: [], moodMatch: 'all' }));
  const setMoodMatch = (moodMatch: SurpriseFilters['moodMatch']) => setFilters((f) => ({ ...f, moodMatch }));

  const moodNames = filters.moods.map((m) => MOOD_LABELS[m]);
  const moodSummary =
    moodNames.length === 0 ? 'Tous les genres' : moodNames.join(filters.moodMatch === 'all' ? ' + ' : ' ou ');
  const toggleExcluded = (g: ExcludedGenre) =>
    setFilters((f) => ({
      ...f,
      excluded: f.excluded.includes(g) ? f.excluded.filter((x) => x !== g) : [...f.excluded, g],
    }));
  const resetAll = () => setFilters((f) => ({ ...DEFAULT_FILTERS, format: f.format }));

  // « Critères : Films · Comédie + Famille • Années 2010 • Avec Tom Cruise • Sans horreur • 14 titres correspondent »
  const criteria = [
    `${FORMAT_SUMMARY[filters.format]} · ${moodSummary}${filters.moods.length > 1 && filters.moodMatch === 'any' ? ' (l’un ou l’autre)' : ''}`,
    filters.period !== 'any' ? PERIOD_LABELS[filters.period] : null,
    filters.person ? `Avec ${filters.person.name}` : null,
    filters.language ? `En ${LANGUAGE_NAMES[filters.language]}` : null,
    ...filters.excluded.map((g) => EXCLUDE_SHORT[g]),
  ].filter(Boolean);
  const strictCombo = filters.moods.length > 1 && filters.moodMatch === 'all';
  const narrowed =
    filters.moods.length > 0 || filters.period !== 'any' || filters.excluded.length > 0 || !!filters.person || !!filters.language;

  /** Phrase libre : filtres déduits, puis tirage immédiat. */
  const submitPrompt = () => {
    if (!prompt.trim()) return;
    const next = filtersFromPrompt(prompt, filters);
    setFilters(next);
    void draw(next);
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close} supportedOrientations={['portrait', 'landscape']}>
      <View style={styles.overlay}>
        <View style={[styles.panel, isTV && styles.panelTV]}>
          {step === 'filters' ? (
            <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
              <Text style={[styles.heading, isTV && styles.headingTV]}>🍿 Qu’est-ce qu’on regarde ce soir ?</Text>
              <TextField
                label="✨ Dites-le avec vos mots (facultatif)"
                value={prompt}
                onChangeText={setPrompt}
                onSubmitEditing={submitPrompt}
                returnKeyType="go"
                autoCapitalize="sentences"
                placeholder="Surprends-moi avec un film en arabe"
                accessibilityLabel="Décrivez ce que vous voulez voir, par exemple : surprends-moi avec un film en arabe"
              />
              <FilterGroup
                title="1. Format"
                options={FORMAT_OPTIONS}
                value={filters.format}
                onChange={(format) => setFilters((f) => ({ ...f, format }))}
                preferredFocus
              />
              <View style={styles.group}>
                <Text style={styles.groupTitle}>
                  2. Genres{' '}
                  <Text style={styles.groupHint}>
                    (plusieurs choix possibles : le titre doit les avoir tous)
                  </Text>
                </Text>
                <View style={styles.chips}>
                  <Chip label="Tous" selected={filters.moods.length === 0} onPress={resetMoods} />
                  {MOODS.map((m) => (
                    <Chip
                      key={m}
                      label={MOOD_LABELS[m]}
                      selected={filters.moods.includes(m)}
                      onPress={() => toggleMood(m)}
                    />
                  ))}
                </View>
                <View style={styles.chips}>
                  {EXCLUDABLE.map((g) => (
                    <Chip
                      key={g}
                      label={`🚫 Sans ${EXCLUDED_GENRE_LABELS[g].toLowerCase()}`}
                      selected={filters.excluded.includes(g)}
                      exclusion
                      onPress={() => toggleExcluded(g)}
                    />
                  ))}
                </View>
              </View>
              <FilterGroup
                title="3. Période"
                options={PERIOD_OPTIONS}
                value={filters.period}
                onChange={(period) => setFilters((f) => ({ ...f, period }))}
              />
              <View style={styles.group}>
                <Text style={styles.groupTitle}>
                  4. Acteur / réalisateur <Text style={styles.groupHint}>(facultatif)</Text>
                </Text>
                <ActorPicker
                  catalog={catalog}
                  value={filters.person}
                  onChange={(person) => setFilters((f) => ({ ...f, person }))}
                />
              </View>
              <FilterGroup
                title="5. Langue"
                options={LANGUAGE_CHOICES}
                value={filters.language ?? 'any'}
                onChange={(choice) => setFilters((f) => ({ ...f, language: choice === 'any' ? null : choice }))}
              />
              <FilterGroup
                title="6. Durée max"
                options={DURATION_OPTIONS}
                value={filters.duration}
                onChange={(duration) => setFilters((f) => ({ ...f, duration }))}
              />
              <Text style={[styles.summary, matchCount === 0 && styles.summaryEmpty]} accessibilityLiveRegion="polite">
                Critères : {criteria.join(' • ')} •{' '}
                {matchCount === null
                  ? 'chargement…'
                  : `${matchCount.toLocaleString('fr-FR')} titre${matchCount > 1 ? 's' : ''} correspond${matchCount > 1 ? 'ent' : ''}`}
              </Text>
              {matchCount === 0 ? (
                <View style={styles.emptyBox}>
                  <Text style={styles.emptyText}>
                    {strictCombo
                      ? `Aucun titre ne combine exactement ${moodNames.join(' + ')}${criteria.length > 1 ? ' avec ces critères' : ''}.`
                      : narrowed
                        ? 'Aucun titre ne correspond à cette combinaison de critères.'
                        : 'Aucun titre disponible dans ce format.'}
                  </Text>
                  <View style={styles.actions}>
                    {strictCombo ? (
                      <Button
                        label="Élargir la recherche (l’un ou l’autre)"
                        variant="secondary"
                        onPress={() => setMoodMatch('any')}
                      />
                    ) : null}
                    {filters.moods.length > 0 ? (
                      <Button label="Réinitialiser les genres" variant="secondary" onPress={resetMoods} />
                    ) : null}
                    {filters.period !== 'any' ? (
                      <Button
                        label="Toutes périodes"
                        variant="secondary"
                        onPress={() => setFilters((f) => ({ ...f, period: 'any' }))}
                      />
                    ) : null}
                    {filters.language ? (
                      <Button
                        label="Toutes langues"
                        variant="secondary"
                        onPress={() => setFilters((f) => ({ ...f, language: null }))}
                      />
                    ) : null}
                    {filters.person ? (
                      <Button
                        label={`Retirer ${filters.person.name}`}
                        variant="secondary"
                        onPress={() => setFilters((f) => ({ ...f, person: null }))}
                      />
                    ) : null}
                    {narrowed ? <Button label="Tout réinitialiser" variant="ghost" onPress={resetAll} /> : null}
                  </View>
                </View>
              ) : filters.moods.length > 1 && filters.moodMatch === 'any' ? (
                <View style={styles.actions}>
                  <Button
                    label="Revenir à l’intersection stricte (ET)"
                    variant="ghost"
                    onPress={() => setMoodMatch('all')}
                  />
                </View>
              ) : null}
              <View style={styles.actions}>
                <Button
                  label={filters.format === 'series' ? '🎲 Trouver une série' : filters.format === 'vod' ? '🎲 Trouver un film' : '🎲 Trouver un titre'}
                  onPress={() => void draw(filters)}
                  disabled={!catalog || matchCount === 0}
                />
                <Button label="Fermer" variant="ghost" onPress={close} />
              </View>
            </ScrollView>
          ) : step === 'drawing' ? (
            <View style={[styles.body, styles.center]}>
              <Text style={styles.drawLabel}>🎲 Tirage au sort…</Text>
              <View style={styles.shuffleCard}>
                {shuffle?.poster ? (
                  <Image source={shuffle.poster} style={StyleSheet.absoluteFill} contentFit="cover" />
                ) : null}
              </View>
              <Text style={styles.shuffleTitle} numberOfLines={1}>
                {shuffle?.title ?? ''}
              </Text>
            </View>
          ) : step === 'empty' ? (
            <View style={[styles.body, styles.center]}>
              <Text style={styles.heading}>Aucun titre ne correspond</Text>
              <Text style={styles.muted}>
                {filters.moods.length > 1 && filters.moodMatch === 'all'
                  ? `Aucun titre restant ne combine exactement ${moodNames.join(' + ')} avec cette durée. `
                  : ''}
                Élargissez les filtres : les titres déjà vus, déjà proposés ou issus de catégories
                verrouillées sont écartés.
              </Text>
              <View style={styles.actions}>
                <Button label="Modifier les filtres" onPress={() => setStep('filters')} hasTVPreferredFocus />
                <Button
                  label="🔄 Réessayer"
                  variant="secondary"
                  onPress={() => {
                    proposed.current.clear();
                    void draw(filters);
                  }}
                />
                <Button label="Fermer" variant="ghost" onPress={close} />
              </View>
            </View>
          ) : item ? (
            <Animated.View
              style={[
                styles.result,
                {
                  opacity: reveal,
                  transform: [{ scale: reveal.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) }],
                },
              ]}
            >
              {item.backdrop ?? item.poster ? (
                <Image
                  source={item.backdrop ?? item.poster}
                  style={StyleSheet.absoluteFill}
                  contentFit="cover"
                  blurRadius={item.backdrop ? 0 : 20}
                  transition={250}
                />
              ) : null}
              <LinearGradient
                colors={['rgba(11,15,25,0.35)', 'rgba(11,15,25,0.9)', '#0B0F19']}
                locations={[0, 0.5, 1]}
                style={StyleSheet.absoluteFill}
              />
              <ScrollView contentContainerStyle={[styles.body, styles.resultBody]}>
                <Text style={styles.drawLabel}>✨ Notre proposition</Text>
                <View style={styles.resultRow}>
                  {item.poster ? (
                    <Image source={item.poster} style={[styles.poster, isTV && styles.posterTV]} contentFit="cover" />
                  ) : null}
                  <View style={styles.resultInfo}>
                    <Text style={[styles.title, isTV && styles.titleTV]} numberOfLines={2}>
                      {item.title}
                    </Text>
                    <Text style={styles.meta}>
                      {[
                        item.kind === 'series' ? 'Série' : 'Film',
                        item.year ? String(item.year) : null,
                        item.rating ? `★ ${item.rating.toFixed(1)}/10` : null,
                        formatDuration(item.durationMin),
                      ]
                        .filter(Boolean)
                        .join('  ·  ')}
                    </Text>
                    {item.genres.length > 0 ? (
                      <Text style={styles.genres} numberOfLines={1}>
                        {item.genres.slice(0, 4).join(' · ')}
                      </Text>
                    ) : null}
                    <Text style={styles.overview} numberOfLines={isTV ? 5 : 6}>
                      {item.overview ?? 'Aucun synopsis disponible.'}
                    </Text>
                  </View>
                </View>
                <View style={styles.actions}>
                  <Button
                    label="▶ Lancer maintenant"
                    onPress={() => suggestion && onLaunch(suggestion)}
                    hasTVPreferredFocus
                  />
                  <Button label="🔄 Une autre proposition" variant="secondary" onPress={() => void draw(filters)} />
                  <Button label="Voir la fiche" variant="secondary" onPress={() => onOpenDetail(item)} />
                  {trailerInfo.youtubeId ? (
                    <Button
                      label={trailerInfo.label}
                      variant="secondary"
                      onPress={() => setTrailer(trailerInfo.youtubeId ?? null)}
                    />
                  ) : null}
                  <Button label="Filtres" variant="ghost" onPress={() => setStep('filters')} />
                </View>
              </ScrollView>
            </Animated.View>
          ) : null}
        </View>
      </View>
      <TrailerModal
        youtubeId={trailer}
        title={item && trailerInfo.tag ? `${item.title} · ${trailerInfo.tag}` : item?.title}
        onClose={() => setTrailer(null)}
      />
    </Modal>
  );
}

/** Puce de genre à bascule (coche ✓ + bordure accentuée quand active). */
function Chip({
  label,
  selected,
  onPress,
  exclusion = false,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  /** Puce d'exclusion : rouge quand active. */
  exclusion?: boolean;
}) {
  return (
    <Focusable
      onPress={onPress}
      focusScale={1.06}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={label}
      style={[styles.chip, selected && (exclusion ? styles.chipExcluded : styles.chipSelected)]}
    >
      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
        {selected ? '✓ ' : ''}
        {label}
      </Text>
    </Focusable>
  );
}

function FilterGroup<T extends string>({
  title,
  options,
  value,
  onChange,
  preferredFocus,
}: {
  title: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  preferredFocus?: boolean;
}) {
  return (
    <View style={styles.group}>
      <Text style={styles.groupTitle}>{title}</Text>
      <View style={styles.chips}>
        {options.map((o, i) => {
          const selected = o.value === value;
          return (
            <Focusable
              key={o.value}
              onPress={() => onChange(o.value)}
              hasTVPreferredFocus={preferredFocus && i === 0}
              focusScale={1.06}
              accessibilityState={{ selected }}
              accessibilityLabel={o.label}
              style={[styles.chip, selected && styles.chipSelected]}
            >
              <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                {selected ? '✓ ' : ''}
                {o.label}
              </Text>
            </Focusable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  panel: {
    width: '100%',
    maxWidth: 640,
    maxHeight: '94%',
    borderRadius: 20,
    backgroundColor: '#0B0F19',
    borderWidth: 1,
    borderColor: 'rgba(0,210,255,0.35)',
    overflow: 'hidden',
  },
  panelTV: {
    maxWidth: 1100,
  },
  body: {
    padding: 22,
    gap: 16,
  },
  center: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 320,
  },
  heading: {
    color: colors.text,
    fontSize: 22,
    fontWeight: '900',
  },
  headingTV: {
    fontSize: 30,
  },
  muted: {
    color: colors.textMuted,
    fontSize: 15,
    lineHeight: 21,
    textAlign: 'center',
  },
  group: {
    gap: 8,
  },
  groupTitle: {
    color: '#00D2FF',
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 1,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: colors.surfaceAlt,
  },
  chipSelected: {
    backgroundColor: '#3A7BD5',
    borderColor: '#00D2FF',
  },
  chipExcluded: {
    backgroundColor: 'rgba(239,68,68,0.35)',
    borderColor: colors.danger,
  },
  groupHint: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '500',
  },
  summary: {
    color: '#00D2FF',
    fontSize: 14,
    fontWeight: '700',
    marginTop: 4,
  },
  summaryEmpty: {
    color: colors.warning,
  },
  emptyBox: {
    gap: 10,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.warning,
    backgroundColor: 'rgba(245,158,11,0.1)',
  },
  emptyText: {
    color: colors.text,
    fontSize: 14,
  },
  chipText: {
    color: colors.textMuted,
    fontSize: 14,
    fontWeight: '700',
  },
  chipTextSelected: {
    color: colors.text,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  drawLabel: {
    color: '#00D2FF',
    fontSize: 14,
    fontWeight: '900',
    letterSpacing: 2,
  },
  shuffleCard: {
    width: 150,
    height: 225,
    borderRadius: 14,
    overflow: 'hidden',
    backgroundColor: colors.surfaceAlt,
    borderWidth: 2,
    borderColor: '#00D2FF',
  },
  shuffleTitle: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '800',
    maxWidth: 420,
  },
  result: {
    minHeight: 360,
  },
  resultBody: {
    paddingTop: 28,
  },
  resultRow: {
    flexDirection: 'row',
    gap: 18,
  },
  poster: {
    width: 110,
    height: 165,
    borderRadius: 12,
  },
  posterTV: {
    width: 190,
    height: 285,
  },
  resultInfo: {
    flex: 1,
    gap: 8,
  },
  title: {
    color: colors.text,
    fontSize: 24,
    fontWeight: '900',
  },
  titleTV: {
    fontSize: 36,
  },
  meta: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
  },
  genres: {
    color: '#00D2FF',
    fontSize: 13,
    fontWeight: '700',
  },
  overview: {
    color: 'rgba(255,255,255,0.88)',
    fontSize: 15,
    lineHeight: 22,
  },
});
