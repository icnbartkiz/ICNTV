/**
 * Applique les filtres IA au catalogue AUTORISÉ du profil actif : films, séries
 * et chaînes des playlists visibles, catégories verrouillées exclues (voir
 * `loadSearchSources`).
 *
 * Pertinence stricte : chaque titre reçoit un score calculé sur son titre, sa
 * catégorie IPTV, ses genres et son synopsis (s'il est connu), croisé avec
 * TMDB (`/search/keyword` + `/discover`).
 *
 * Intersection stricte (ET) : type, CHAQUE genre demandé, période, note
 * minimale, langue, acteur et thèmes doivent tous être satisfaits. Un titre qui
 * manque un seul critère n'est JAMAIS renvoyé, même si la liste est courte :
 * aucun remplissage avec le reste du catalogue.
 */
import {
  AI_GENRE_PATTERNS,
  AI_GENRE_TMDB_IDS,
  genresFromTmdbIds,
  isEmptyFilters,
  LIVE_GENRES,
  type AiFilters,
  type AiGenre,
} from './aiFilters';
import { normalizeTerm, themeGenre, themeTerms } from './aiThemes';
import { languageSignals } from '../catalog/languageDetector';
import {
  findPersonInCatalog,
  getCachedDetails,
  itemMatchesLanguage,
  matchTmdbInCatalog,
  type DiscoveryCatalog,
  type DiscoveryItem,
} from '../discovery';
import { containsAll, currentProgramme, queryTokens, searchText, cleanChannelName, type LiveMatch, type LiveSchedules } from '../liveSearch';
import {
  buildFilmography,
  discoverTmdb,
  getTmdbCombinedCredits,
  hasTmdbKey,
  searchTmdbKeywords,
  searchTmdbPeople,
  type TmdbListItem,
} from '../metadata/tmdb';
import { resolveRating } from '../ratings';
import type { ChannelHit } from '../search';
import { dedupeMedia, type DedupedMedia } from '../mediaDedup';
import { getNormalizedPlot, getNormalizedTitles, normalizeCatalogTitle, prepareQuery, scoreItemByQuery } from '@/store/catalogStore';

export interface AiResults {
  /** Une entrée par œuvre (variantes [FR] / [4K] / autres playlists regroupées). */
  movies: DedupedMedia[];
  series: DedupedMedia[];
  channels: LiveMatch[];
  /** Acteur demandé mais introuvable dans le catalogue. */
  actorNotFound?: boolean;
  /** Titres du catalogue confirmés par TMDB (mots-clés / genres). */
  tmdbConfirmed?: number;
  /** Croisement TMDB : utilisé, ou raison pour laquelle il ne l'a pas été. */
  tmdb?: TmdbStatus;
  /** Œuvres (dédoublonnées) du catalogue correspondant aux `suggestedTitles` de l'IA, placées en tête. */
  suggestedFound?: number;
  /** Raison du match de chaque œuvre (clé de l'entrée dédoublonnée) : badge sur la carte. */
  reasons?: Map<string, MatchReason>;
}

/** `ai-title` : ✨ titre identifié par l'IA (niveau 1) ; `synopsis` : 📖 trouvé dans le synopsis (niveau 2). */
export type MatchReason = 'ai-title' | 'synopsis';

/**
 * - `keywords` : liste exacte d'œuvres TMDB pour les mots-clés thématiques ;
 * - `genres` : confirmation par genre seulement ;
 * - `no-key` : pas de clé TMDB, filtrage local uniquement ;
 * - `unknown-keywords` : mots-clés inconnus de TMDB ;
 * - `unavailable` : TMDB injoignable ;
 * - `skipped` : pas nécessaire (direct, aucun thème ni genre).
 */
export type TmdbStatus = 'keywords' | 'genres' | 'no-key' | 'unknown-keywords' | 'unavailable' | 'skipped';

const MEDIA_LIMIT = 40;
const LIVE_LIMIT = 40;

const matchesGenre = (text: string, genre: AiGenre) => AI_GENRE_PATTERNS[genre].test(text);

/** Le direct est-il concerné par ces filtres ? */
export function wantsLive(f: AiFilters): boolean {
  if (f.contentType === 'live') return true;
  if (f.contentType !== 'all') return false;
  return f.epgKeywords.length > 0 || f.includeGenres.some((g) => LIVE_GENRES.has(g) && g !== 'documentary' && g !== 'kids');
}

/** Clés des titres du catalogue où figure la personne (TMDB + casting local). */
export async function resolveActorKeys(catalog: DiscoveryCatalog, name: string): Promise<Set<string>> {
  let credits: Parameters<typeof findPersonInCatalog>[1] = [];
  let resolvedName = name;
  if (await hasTmdbKey()) {
    const [person] = await searchTmdbPeople(name, 1).catch(() => []);
    if (person) {
      resolvedName = person.name;
      const { cast, crew } = await getTmdbCombinedCredits(person.id).catch(() => ({ cast: [], crew: [] }));
      // Mêmes règles strictes que la fiche acteur : vrais rôles de fiction (plus la réalisation).
      credits = buildFilmography(cast, person.known_for_department === 'Directing' ? crew : []);
    }
  }
  const { available } = findPersonInCatalog(catalog, credits, resolvedName);
  return new Set(available.map((i) => i.key));
}

// --- Croisement TMDB -------------------------------------------------------------------

/** Ce que TMDB confirme pour un titre du catalogue. */
interface TmdbEvidence {
  /** Genres TMDB du titre (pour l'inclusion ET l'exclusion). */
  genres: Set<AiGenre>;
  /** Trouvé via les mots-clés thématiques (religion, faith…). */
  keyword: boolean;
  /** Langue originale TMDB (`original_language`). */
  originalLanguage?: string;
}

type TmdbKind = 'movie' | 'tv';

/**
 * Interroge TMDB en parallèle : `/search/keyword` (mots-clés anglais) puis
 * `/discover/movie|tv` (mots-clés en OU, genres demandés en ET, plus une
 * passe mots-clés seuls), et croise les titres FR + VO avec le catalogue.
 */
interface TmdbCross {
  evidence: Map<string, TmdbEvidence>;
  status: TmdbStatus;
}

async function crossWithTmdb(catalog: DiscoveryCatalog, f: AiFilters): Promise<TmdbCross> {
  const evidence = new Map<string, TmdbEvidence>();
  if (f.contentType === 'live') return { evidence, status: 'skipped' };
  const wantsKeywords = f.tmdbKeywordQueries.length > 0;
  if (!wantsKeywords && f.includeGenres.length === 0 && !f.language) return { evidence, status: 'skipped' };
  if (!(await hasTmdbKey())) return { evidence, status: 'no-key' };
  let failures = 0;

  const keywordIds = wantsKeywords
    ? [
        ...new Set(
          (
            await Promise.all(
              f.tmdbKeywordQueries.map((q) =>
                searchTmdbKeywords(q, 2).catch(() => {
                  failures++;
                  return [];
                }),
              ),
            )
          )
            .flat()
            .map((k) => k.id),
        ),
      ].slice(0, 6)
    : [];
  // Mots-clés demandés mais inconnus de TMDB : le croisement par genre seul serait hors-sujet.
  if (wantsKeywords && keywordIds.length === 0) {
    return { evidence, status: failures === f.tmdbKeywordQueries.length ? 'unavailable' : 'unknown-keywords' };
  }

  const kinds: TmdbKind[] = f.contentType === 'movie' ? ['movie'] : f.contentType === 'series' ? ['tv'] : ['movie', 'tv'];
  const jobs: Promise<{ list: TmdbListItem[]; keyword: boolean }>[] = [];
  const run = (kind: TmdbKind, params: Parameters<typeof discoverTmdb>[1], keyword: boolean) =>
    jobs.push(
      discoverTmdb(kind, params)
        .then((list) => ({ list, keyword }))
        .catch(() => {
          failures++;
          return { list: [] as TmdbListItem[], keyword };
        }),
    );

  for (const kind of kinds) {
    const genreIds = f.includeGenres
      .map((g) => AI_GENRE_TMDB_IDS[g][kind])
      .filter((id): id is number => id !== undefined);
    if (keywordIds.length) {
      run(kind, { keywordIds, genreIds, page: 1 }, true);
      run(kind, { keywordIds, genreIds, page: 2 }, true);
      // Mots-clés seuls : le genre est alors vérifié via `genre_ids`.
      if (genreIds.length) run(kind, { keywordIds, page: 1 }, true);
    } else if (genreIds.length) {
      run(kind, { genreIds, page: 1 }, false);
      run(kind, { genreIds, page: 2 }, false);
    }
    // Langue : œuvres dont la langue originale est demandée (titres sans tag de langue IPTV).
    if (f.language) {
      for (const page of [1, 2, 3]) run(kind, { originalLanguage: f.language, genreIds, page }, false);
    }
  }

  const results = await Promise.all(jobs);
  if (failures === jobs.length) return { evidence, status: 'unavailable' };
  for (const { list, keyword } of results) {
    for (const [key, t] of matchTmdbInCatalog(catalog, list)) {
      const genres = genresFromTmdbIds(t.genre_ids);
      const prev = evidence.get(key);
      if (prev) {
        genres.forEach((g) => prev.genres.add(g));
        prev.keyword ||= keyword;
        prev.originalLanguage ??= t.original_language;
      } else {
        evidence.set(key, { genres, keyword, originalLanguage: t.original_language });
      }
    }
  }
  return { evidence, status: keywordIds.length ? 'keywords' : 'genres' };
}

// --- Matching des mots-clés ------------------------------------------------------------

/** Mots-clés prêts pour `searchText` (minuscules, sans accents). */
const prepareTerms = (terms: readonly string[]) => [...new Set(terms.map(normalizeTerm).filter((t) => t.length >= 2))];

/**
 * Mot entier (avec pluriel simple) ; préfixe autorisé pour les mots longs
 * (« spirituel » → « spirituelle ») sans que « god » attrape « godzilla ».
 */
function hasTerm(text: string, term: string): boolean {
  if (!text) return false;
  if (term.length >= 6) return text.includes(` ${term}`);
  return text.includes(` ${term} `) || text.includes(` ${term}s `) || text.includes(` ${term}x `);
}

const countTerms = (text: string, terms: readonly string[]) => terms.reduce((n, t) => n + (hasTerm(text, t) ? 1 : 0), 0);

interface ThemeRequirement {
  label: string;
  genre?: AiGenre;
  terms: string[];
}

/** Thèmes à satisfaire (chacun) : mots-clés du dictionnaire, sinon ceux de l'IA. */
function themeRequirements(f: AiFilters): ThemeRequirement[] {
  const aiTerms = prepareTerms(f.searchTerms);
  if (f.themes.length === 0) {
    // Mots-clés sans thème ni genre ni acteur : ils deviennent l'unique critère.
    const standalone = (aiTerms.length > 0 || f.tmdbKeywordQueries.length > 0) && f.includeGenres.length === 0 && !f.actorName;
    return standalone ? [{ label: 'mots-clés', terms: aiTerms }] : [];
  }
  return f.themes.map((label) => ({ label, genre: themeGenre(label), terms: prepareTerms(themeTerms(label) ?? f.searchTerms) }));
}

// --- Titres identifiés par l'IA (`suggestedTitles`) ---------------------------------------

/** Longueur minimale d'un titre suggéré pour accepter un préfixe (« rampage » → « Rampage : Hors de contrôle »). */
const PREFIX_MIN_LENGTH = 6;

/**
 * Rang du titre normalisé (tags IPTV `[FR]`, `4K`, `(2007)`, accents et
 * ponctuation déjà retirés) dans les suggestions de l'IA, `-1` s'il n'y figure
 * pas. Les correspondances exactes passent avant les inclusions partielles
 * (« rampage » ⊂ « rampagehorsdecontrole ») : rang = 2 × position (+1 si partielle).
 */
function suggestionRank(normalizedTitle: string, suggestions: readonly string[]): number {
  if (!normalizedTitle) return -1;
  let partial = -1;
  for (let i = 0; i < suggestions.length; i++) {
    const s = suggestions[i];
    if (normalizedTitle === s) return i * 2;
    if (partial < 0 && s.length >= PREFIX_MIN_LENGTH && normalizedTitle.includes(s)) partial = i * 2 + 1;
    else if (partial < 0 && normalizedTitle.length >= PREFIX_MIN_LENGTH && s.startsWith(normalizedTitle)) partial = i * 2 + 1;
  }
  return partial;
}

/** Score minimal d'un synopsis (niveau 2) : un mot sur un, ou au moins un tiers des mots-clés. */
const plotThreshold = (terms: number) => (terms >= 2 ? 50 : 40);
const PLOT_LIMIT = 40;

/** Suggestions de l'IA normalisées comme les titres du catalogue (dédoublonnées, ordre conservé). */
export const normalizeSuggestions = (titles: readonly string[]) =>
  [...new Set(titles.map(normalizeCatalogTitle).filter((t) => t.length >= 2))];

// --- Films & séries ---------------------------------------------------------------------

function filterMedia(
  catalog: DiscoveryCatalog,
  f: AiFilters,
  actorKeys: Set<string> | null,
  tmdb: Map<string, TmdbEvidence>,
  /** TMDB a fourni la liste exacte des œuvres du thème : les indices faibles ne suffisent plus. */
  tmdbAuthoritative: boolean,
): { items: DiscoveryItem[]; reasons: Map<string, MatchReason> } {
  const reasons = new Map<string, MatchReason>();
  if (f.contentType === 'live') return { items: [], reasons };
  // Titres identifiés par l'IA : comparés au `normalizedTitle` pré-calculé du catalogue.
  const suggestions = normalizeSuggestions(f.suggestedTitles);
  const normalizedTitles = suggestions.length ? getNormalizedTitles(catalog.items) : null;
  type Pinned = { item: DiscoveryItem; rank: number; rating: number };
  const pinned: Pinned[] = [];
  const titleTokens = f.titleKeywords.flatMap(queryTokens);
  const themes = themeRequirements(f);
  const bonusTerms = prepareTerms(f.searchTerms);
  type Scored = { item: DiscoveryItem; score: number; rating: number };
  const scored: Scored[] = [];

  for (let index = 0; index < catalog.items.length; index++) {
    const item = catalog.items[index];
    // 1. Filtres durs (type, acteur, période, note, durée, titre).
    if (f.contentType === 'movie' && item.kind !== 'vod') continue;
    if (f.contentType === 'series' && item.kind !== 'series') continue;
    // Niveau 1 : titre identifié par l'IA. Mots-clés et genres sont alors complètement ignorés.
    if (normalizedTitles) {
      const rank = suggestionRank(normalizedTitles[index], suggestions);
      if (rank >= 0) pinned.push({ item, rank, rating: resolveRating(item.key, item.rating) ?? 0 });
      continue;
    }
    if (actorKeys && !actorKeys.has(item.key)) continue;
    if (f.yearMin && (!item.year || item.year < f.yearMin)) continue;
    if (f.yearMax && (!item.year || item.year > f.yearMax)) continue;
    const rating = resolveRating(item.key, item.rating) ?? 0;
    if (f.minRating && rating < f.minRating) continue;
    if (f.maxDurationMinutes && item.durationMin && item.durationMin > f.maxDurationMinutes) continue;
    const title = searchText(item.title);
    if (titleTokens.length && !containsAll(title, titleTokens)) continue;
    // Langue : tags IPTV, sinon langue originale TMDB (fiche en cache ou `/discover`).
    if (f.language && !itemMatchesLanguage(item, f.language, tmdb.get(item.key)?.originalLanguage)) continue;

    // 2. Textes du titre : genres + catégorie IPTV, synopsis (fiche en cache si besoin).
    const cached = getCachedDetails(item.key);
    const genres = cached?.genres.length ? [...new Set([...item.genres, ...cached.genres])] : item.genres;
    const genreText = searchText([...genres, item.categoryName].join(' '));
    const category = searchText(item.categoryName);
    const genresOnly = searchText(genres.join(' '));
    const overview = searchText(item.overview ?? cached?.overview);
    const evidence = tmdb.get(item.key);

    // 3. Exclusions (genres locaux ou TMDB).
    if (f.excludeGenres.some((g) => matchesGenre(genreText, g) || evidence?.genres.has(g))) continue;

    let score = 0;

    // 4. Genres demandés : TOUS (intersection ET), sinon le titre est écarté.
    if (f.includeGenres.length) {
      const hits = f.includeGenres.filter((g) => matchesGenre(genreText, g) || evidence?.genres.has(g)).length;
      if (hits < f.includeGenres.length) continue;
      score += hits * 10;
    }

    // 5. Thèmes : CHACUN doit être retrouvé (mots-clés, genre équivalent ou mots-clés TMDB).
    let themeMissing = false;
    for (const theme of themes) {
      const strongHits =
        countTerms(title, theme.terms) * 8 + countTerms(category, theme.terms) * 5 + countTerms(genresOnly, theme.terms) * 5;
      const overviewHits = countTerms(overview, theme.terms);
      const termScore = Math.min(30, strongHits + overviewHits * 3);
      const byGenre = !!theme.genre && (matchesGenre(genreText, theme.genre) || !!evidence?.genres.has(theme.genre));
      const byTmdb = !!evidence?.keyword;
      // Avec la liste TMDB, un seul mot isolé dans le synopsis (« dieu », « guerre »…) ne suffit pas.
      const localOk = tmdbAuthoritative ? strongHits > 0 || overviewHits >= 2 : termScore > 0;
      if (!localOk && !byGenre && !byTmdb) {
        themeMissing = true;
        break;
      }
      score += termScore + (byTmdb ? 25 : 0) + (byGenre ? 6 : 0);
    }
    if (themeMissing) continue;

    // 6. Bonus : autres synonymes fournis par l'IA, acteur, confirmation TMDB.
    if (bonusTerms.length) score += Math.min(10, countTerms(`${title}${overview}`, bonusTerms) * 2);
    if (actorKeys) score += 20;
    if (evidence && !themes.length) score += 8;

    scored.push({ item, score, rating });
  }
  // Sans titre identifié : critères habituels, seulement s'il y en a (sinon tout le catalogue passerait).
  const hasCriteria = !isEmptyFilters({ ...f, plotKeywords: [], suggestedTitles: [] });
  const rest = hasCriteria ? scored : [];
  const head = pinned.sort((a, b) => a.rank - b.rank || b.rating - a.rating || (b.item.year ?? 0) - (a.item.year ?? 0)).map((p) => p.item);
  const tail = rest
    .sort((a, b) => {
      const byYear = (b.item.year ?? 0) - (a.item.year ?? 0);
      if (f.sortBy === 'rating') return b.rating - a.rating || b.score - a.score || byYear;
      if (f.sortBy === 'year') return byYear || b.score - a.score || b.rating - a.rating;
      return b.score - a.score || b.rating - a.rating || byYear;
    })
    .map((s) => s.item);
  head.forEach((i) => reasons.set(i.key, 'ai-title'));

  // Niveau 2 : synopsis local (`normalizedPlot`) contre les mots-clés d'intrigue, en complément.
  const plot = plotMatches(catalog, f, new Set([...head, ...tail].map((i) => i.key)));
  plot.forEach((i) => reasons.set(i.key, 'synopsis'));
  return { items: [...head, ...tail, ...plot], reasons };
}

/** Films / séries dont le synopsis contient les `plotKeywords` (meilleur score d'abord). */
function plotMatches(catalog: DiscoveryCatalog, f: AiFilters, exclude: Set<string>): DiscoveryItem[] {
  if (f.plotKeywords.length === 0) return [];
  const terms = prepareQuery(f.plotKeywords);
  const titles = getNormalizedTitles(catalog.items);
  const threshold = plotThreshold(terms.words.length);
  const hits: { item: DiscoveryItem; score: number; rating: number }[] = [];
  for (let index = 0; index < catalog.items.length; index++) {
    const item = catalog.items[index];
    if (exclude.has(item.key)) continue;
    if (f.contentType === 'movie' && item.kind !== 'vod') continue;
    if (f.contentType === 'series' && item.kind !== 'series') continue;
    const plotText = item.overview ?? getCachedDetails(item.key)?.overview;
    const score = scoreItemByQuery({ normalizedTitle: titles[index], normalizedPlot: getNormalizedPlot(item, plotText) }, terms);
    if (score >= threshold) hits.push({ item, score, rating: resolveRating(item.key, item.rating) ?? 0 });
  }
  return hits
    .sort((a, b) => b.score - a.score || b.rating - a.rating)
    .slice(0, PLOT_LIMIT * 3)
    .map((h) => h.item);
}

// --- Chaînes en direct ---------------------------------------------------------------------

function filterLive(channels: ChannelHit[], schedules: LiveSchedules | null, f: AiFilters): LiveMatch[] {
  if (!wantsLive(f)) return [];
  const epgTokens = f.epgKeywords.map(queryTokens).filter((t) => t.length > 0);
  const titleTokens = f.titleKeywords.flatMap(queryTokens);
  const genres = f.includeGenres;
  const themeTerms = [...new Set(themeRequirements(f).flatMap((t) => t.terms))];
  const hasCriteria = genres.length > 0 || epgTokens.length > 0 || titleTokens.length > 0 || themeTerms.length > 0;
  // Langue seule : toutes les chaînes de cette langue conviennent.
  const now = Date.now();
  const out: LiveMatch[] = [];
  for (const c of channels) {
    const name = searchText(cleanChannelName(c.item.name));
    const category = searchText(c.categoryName);
    const programme = currentProgramme(schedules, c.key, now);
    const programmeText = programme ? searchText(`${programme.title} ${programme.description ?? ''}`) : '';
    const channelText = `${name}${category}`;
    if (f.excludeGenres.some((g) => matchesGenre(channelText, g) || (programmeText && matchesGenre(programmeText, g)))) continue;
    if (titleTokens.length && !containsAll(name, titleTokens)) continue;
    // Langue d'une chaîne : tags de son nom et de sa catégorie (« AR | MBC 1 », « TURK »…).
    if (f.language && !languageSignals(c.item.name, c.categoryName).tags.has(f.language)) continue;

    let score = 0;
    const via: LiveMatch['via'] = [];
    for (const g of genres) {
      if (matchesGenre(channelText, g)) {
        score += 3;
        if (!via.includes('category')) via.push('category');
      } else if (programmeText && matchesGenre(programmeText, g)) {
        score += 2;
        if (!via.includes('epg')) via.push('epg');
      }
    }
    for (const tokens of epgTokens) {
      if (programmeText && containsAll(programmeText, tokens)) {
        score += 5;
        if (!via.includes('epg')) via.push('epg');
      } else if (containsAll(channelText, tokens)) {
        score += 1;
      }
    }
    if (themeTerms.length) {
      const inProgramme = countTerms(programmeText, themeTerms);
      const inChannel = countTerms(channelText, themeTerms);
      score += inProgramme * 4 + inChannel * 2;
      if (inProgramme && !via.includes('epg')) via.push('epg');
      if (inChannel && !via.includes('category')) via.push('category');
    }
    if (titleTokens.length) {
      score += 4;
      via.push('name');
    }
    if (hasCriteria && score === 0) continue;
    out.push({ ...c, score, via, programme });
    if (!hasCriteria && out.length >= LIVE_LIMIT) break;
  }
  return out.sort((a, b) => b.score - a.score || Number(!!b.programme) - Number(!!a.programme)).slice(0, LIVE_LIMIT);
}

export async function applyAiFilters(
  catalog: DiscoveryCatalog,
  channels: ChannelHit[],
  schedules: LiveSchedules | null,
  f: AiFilters,
): Promise<AiResults> {
  const [actorKeys, cross] = await Promise.all([
    f.actorName && f.contentType !== 'live' ? resolveActorKeys(catalog, f.actorName) : Promise.resolve(null),
    // Titres identifiés par l'IA : genres / mots-clés ignorés, aucun croisement TMDB nécessaire.
    f.suggestedTitles.length
      ? Promise.resolve<TmdbCross>({ evidence: new Map(), status: 'skipped' })
      : crossWithTmdb(catalog, f).catch((): TmdbCross => ({ evidence: new Map(), status: 'unavailable' })),
  ]);
  const tmdb = cross.evidence;
  const filtered = filterMedia(catalog, f, actorKeys, tmdb, cross.status === 'keywords');
  const media = dedupeMedia(filtered.items);
  const movies = media.filter((m) => m.kind === 'vod').slice(0, MEDIA_LIMIT);
  const series = media.filter((m) => m.kind === 'series').slice(0, MEDIA_LIMIT);
  return {
    movies,
    series,
    channels: filterLive(channels, schedules, f),
    actorNotFound: !!actorKeys && actorKeys.size === 0,
    tmdbConfirmed: [...movies, ...series].filter((m) => [m, ...m.alternatives].some((v) => tmdb.has(v.key))).length,
    tmdb: cross.status,
    suggestedFound: media.filter((m) => [m, ...m.alternatives].some((v) => filtered.reasons.get(v.key) === 'ai-title')).length,
    reasons: new Map(
      media.flatMap((m) => {
        const reason = [m, ...m.alternatives].map((v) => filtered.reasons.get(v.key)).find((r) => r !== undefined);
        return reason ? [[m.key, reason] as const] : [];
      }),
    ),
  };
}
