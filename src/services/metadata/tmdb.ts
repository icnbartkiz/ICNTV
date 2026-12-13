/**
 * Client TMDB (API v3). Accepte une « clé API » v3 (32 caractères hexa) ou un
 * « jeton d'accès en lecture » v4 (JWT, envoyé en Bearer).
 */
import { createTimeoutSignal, NetworkError, toNetworkError } from '../http';
import { tmdbKeyStore } from '@/storage/secureStore';
import { whenSecondaryAllowed } from '../playbackPriority';

const API = 'https://api.themoviedb.org/3';
const IMAGE = 'https://image.tmdb.org/t/p';
const LANGUAGE = 'fr-FR';
const TTL_MS = 6 * 3_600_000;

export type TmdbImageSize = 'w185' | 'w342' | 'w500' | 'w780' | 'w1280' | 'h632' | 'original';

export function tmdbImage(path: string | null | undefined, size: TmdbImageSize): string | undefined {
  return path ? `${IMAGE}/${size}${path}` : undefined;
}

// --- Types (sous-ensemble utile des réponses) --------------------------------------

export interface TmdbGenre {
  id: number;
  name: string;
}

export interface TmdbCastMember {
  id: number;
  name: string;
  character?: string;
  profile_path: string | null;
  order?: number;
  known_for_department?: string;
}

export interface TmdbCrewMember {
  id: number;
  name: string;
  job: string;
  department?: string;
  profile_path: string | null;
}

export interface TmdbVideo {
  key: string;
  site: string;
  type: string;
  official?: boolean;
  iso_639_1?: string;
}

interface TmdbCommon {
  id: number;
  /** Langue originale (ISO 639-1 : « en », « fr », « ja »…). */
  original_language?: string;
  overview: string;
  poster_path: string | null;
  backdrop_path: string | null;
  vote_average: number;
  genres: TmdbGenre[];
  credits?: { cast: TmdbCastMember[]; crew: TmdbCrewMember[] };
  videos?: { results: TmdbVideo[] };
}

export interface TmdbMovie extends TmdbCommon {
  title: string;
  original_title: string;
  release_date: string;
  runtime: number | null;
}

export interface TmdbTv extends TmdbCommon {
  name: string;
  original_name: string;
  first_air_date: string;
  episode_run_time: number[];
  created_by?: { id: number; name: string; profile_path: string | null }[];
}

export interface TmdbPerson {
  id: number;
  name: string;
  biography: string;
  birthday: string | null;
  deathday: string | null;
  place_of_birth: string | null;
  profile_path: string | null;
  known_for_department?: string;
}

export interface TmdbCredit {
  id: number;
  media_type: 'movie' | 'tv';
  title?: string;
  original_title?: string;
  name?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path: string | null;
  popularity: number;
  vote_average?: number;
  vote_count?: number;
  genre_ids?: number[];
  episode_count?: number;
  character?: string;
  job?: string;
}

export interface TmdbSearchResult {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  popularity: number;
}

// --- Requêtes ------------------------------------------------------------------

const cache = new Map<string, { at: number; promise: Promise<unknown> }>();

/**
 * Clé TMDB intégrée à ICNTV : utilisée tant qu'aucune clé personnalisée n'est
 * enregistrée dans SecureStore. `EXPO_PUBLIC_TMDB_API_KEY` (.env / EAS) prime
 * sur la valeur codée en dur.
 */
export const DEFAULT_TMDB_API_KEY = process.env.EXPO_PUBLIC_TMDB_API_KEY?.trim() || 'e78d80e6037b5aec9111a3e032a5b633';

export type TmdbKeySource = 'custom' | 'default';

/** Clé lue une fois par session (invalidée par `setTmdbApiKey`). */
let keyPromise: Promise<{ key: string; source: TmdbKeySource } | null> | null = null;
const resolveKey = () =>
  (keyPromise ??= tmdbKeyStore
    .get()
    .catch(() => null)
    .then((custom) => {
      if (custom?.trim()) return { key: custom.trim(), source: 'custom' as const };
      return DEFAULT_TMDB_API_KEY ? { key: DEFAULT_TMDB_API_KEY, source: 'default' as const } : null;
    }));
const getKey = async () => (await resolveKey())?.key ?? null;

/** Origine de la clé active : personnalisée, intégrée par défaut, ou aucune. */
export async function getTmdbKeySource(): Promise<TmdbKeySource | null> {
  return (await resolveKey())?.source ?? null;
}

export async function setTmdbApiKey(key: string | null) {
  await tmdbKeyStore.set(key);
  keyPromise = null;
  cache.clear();
}

export async function hasTmdbKey(): Promise<boolean> {
  return !!(await getKey());
}

async function request<T>(
  path: string,
  params: Record<string, string | number | undefined> = {},
  apiKey?: string,
): Promise<T> {
  const key = apiKey ?? (await getKey());
  if (!key) throw new NetworkError('auth', 'Aucune clé TMDB configurée.');
  const isBearer = key.startsWith('eyJ');
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) query.set(k, String(v));
  if (!isBearer) query.set('api_key', key);
  const url = `${API}${path}?${query.toString()}`;

  const cacheKey = apiKey ? null : url;
  const hit = cacheKey ? cache.get(cacheKey) : undefined;
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise as Promise<T>;

  const promise = (async () => {
    // Lecture vidéo en démarrage : l'enrichissement TMDB attend la fin de la fenêtre de priorité.
    await whenSecondaryAllowed();
    const timeout = createTimeoutSignal(15_000);
    try {
      const response = await fetch(url, {
        signal: timeout.signal,
        headers: {
          Accept: 'application/json',
          ...(isBearer && { Authorization: `Bearer ${key}` }),
        },
      });
      if (response.status === 401) throw new NetworkError('auth', 'Clé TMDB invalide.', 401);
      if (response.status === 404) throw new NetworkError('http', 'Introuvable sur TMDB.', 404);
      if (!response.ok) throw new NetworkError('http', `TMDB indisponible (HTTP ${response.status}).`, response.status);
      return (await response.json()) as T;
    } catch (error) {
      throw toNetworkError(error, timeout.didTimeout(), false);
    } finally {
      timeout.cleanup();
    }
  })();
  if (cacheKey) {
    cache.set(cacheKey, { at: Date.now(), promise });
    promise.catch(() => cache.delete(cacheKey));
  }
  return promise;
}

/** Vérifie une clé avant de l'enregistrer. */
export async function validateTmdbKey(key: string): Promise<boolean> {
  try {
    await request('/configuration', {}, key.trim());
    return true;
  } catch (error) {
    if (error instanceof NetworkError && error.code === 'auth') return false;
    throw error;
  }
}

const APPEND = 'credits,videos';
const VIDEO_LANGUAGES = 'fr,en,null';

export const getTmdbMovie = (id: number | string) =>
  request<TmdbMovie>(`/movie/${id}`, { language: LANGUAGE, append_to_response: APPEND, include_video_language: VIDEO_LANGUAGES });

export const getTmdbTv = (id: number | string) =>
  request<TmdbTv>(`/tv/${id}`, { language: LANGUAGE, append_to_response: APPEND, include_video_language: VIDEO_LANGUAGES });

export interface TmdbSeason {
  season_number: number;
  episodes: {
    episode_number: number;
    name: string;
    overview: string;
    still_path: string | null;
    runtime: number | null;
  }[];
}

export const getTmdbSeason = (tvId: number | string, season: number) =>
  request<TmdbSeason>(`/tv/${tvId}/season/${season}`, { language: LANGUAGE });

export async function getTmdbPerson(id: number | string): Promise<TmdbPerson> {
  const person = await request<TmdbPerson>(`/person/${id}`, { language: LANGUAGE });
  if (!person.biography) {
    // Beaucoup de biographies n'existent qu'en anglais.
    const en = await request<TmdbPerson>(`/person/${id}`, { language: 'en-US' }).catch(() => null);
    if (en?.biography) return { ...person, biography: en.biography };
  }
  return person;
}

export async function getTmdbCombinedCredits(id: number | string) {
  const data = await request<{ cast: TmdbCredit[]; crew: TmdbCredit[] }>(
    `/person/${id}/combined_credits`,
    { language: LANGUAGE },
  );
  return { cast: data.cast ?? [], crew: data.crew ?? [] };
}

/** Genres non fictionnels : documentaire (99), infos (10763), télé-réalité (10764), talk-show (10767). */
const NON_FICTION_GENRES = new Set([99, 10763, 10764, 10767]);
/** Apparitions en tant que soi-même, invité, images d'archive ou rôle non crédité. */
const SELF_CHARACTER =
  /\b(self|himself|herself|themselves|myself|guest|archive footage|uncredited|non cr[ée]dit[ée]|lui[- ]m[eê]me|elle[- ]m[eê]me)\b/i;

export interface FilmographyCredit extends TmdbCredit {
  /** Personnages (plusieurs rôles dans une même œuvre fusionnés) ou « Réalisation ». */
  roles: string[];
}

/** Clé unique d'une œuvre TMDB. */
export const filmographyKey = (c: Pick<TmdbCredit, 'media_type' | 'id'>) => `${c.media_type}-${c.id}`;

/**
 * Vrai rôle de fiction, filtre strict :
 * - personnage renseigné, sans « self / himself / herself / guest / archive footage / uncredited » ;
 * - aucun genre non fictionnel (documentaire, infos, télé-réalité, talk-show) ;
 * - affiche présente (les vidéos sans affiche sont des bonus, making-of, clips…).
 */
export function isActingCredit(c: TmdbCredit): boolean {
  if (c.media_type !== 'movie' && c.media_type !== 'tv') return false;
  if (!c.poster_path) return false;
  if ((c.genre_ids ?? []).some((g) => NON_FICTION_GENRES.has(g))) return false;
  const character = c.character?.trim() ?? '';
  return character.length > 0 && !SELF_CHARACTER.test(character);
}

/** Notoriété : nombre de votes (œuvres majeures) puis popularité du moment. */
export const notorietyScore = (c: Pick<TmdbCredit, 'vote_count' | 'popularity'>) =>
  Math.log10((c.vote_count ?? 0) + 1) * 2 + Math.log10((c.popularity ?? 0) + 1);

/**
 * Filmographie d'une personne : crédits `cast` uniquement (plus la réalisation
 * / création pour un réalisateur), filtrés par `isActingCredit`, dédoublonnés
 * par `${media_type}-${id}` et triés par popularité et nombre de votes
 * décroissants (`notorietyScore`).
 */
export function buildFilmography(cast: TmdbCredit[], crew: TmdbCredit[] = []): FilmographyCredit[] {
  const byKey = new Map<string, FilmographyCredit>();
  const add = (c: TmdbCredit, roles: string[]) => {
    const key = filmographyKey(c);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...c, roles: [...new Set(roles)] });
      return;
    }
    for (const r of roles) if (!existing.roles.includes(r)) existing.roles.push(r);
    // Garde les compteurs les plus complets entre les doublons.
    existing.vote_count = Math.max(existing.vote_count ?? 0, c.vote_count ?? 0);
    existing.popularity = Math.max(existing.popularity ?? 0, c.popularity ?? 0);
  };
  for (const c of cast) {
    if (!isActingCredit(c)) continue;
    add(c, (c.character ?? '').split(/\s*\/\s*/).map((r) => r.trim()).filter(Boolean));
  }
  for (const c of crew) {
    if (c.job !== 'Director' && c.job !== 'Creator') continue;
    if (!isActingCredit({ ...c, character: 'role' })) continue;
    add(c, [c.job === 'Director' ? 'Réalisation' : 'Création']);
  }
  return [...byKey.values()].sort((a, b) => notorietyScore(b) - notorietyScore(a));
}

async function search(kind: 'movie' | 'tv', title: string, year?: number) {
  const params = { query: title, language: LANGUAGE, include_adult: 'false' };
  const yearParam = kind === 'movie' ? { year } : { first_air_date_year: year };
  let { results } = await request<{ results: TmdbSearchResult[] }>(`/search/${kind}`, { ...params, ...yearParam });
  // Année parfois fausse dans les playlists : seconde tentative sans.
  if (results.length === 0 && year) {
    ({ results } = await request<{ results: TmdbSearchResult[] }>(`/search/${kind}`, params));
  }
  return results[0] ?? null;
}

export const searchTmdbMovie = (title: string, year?: number) => search('movie', title, year);
export const searchTmdbTv = (title: string, year?: number) => search('tv', title, year);

export async function searchTmdbPerson(name: string) {
  const { results } = await request<{ results: (TmdbSearchResult & { profile_path: string | null })[] }>(
    '/search/person',
    { query: name, language: LANGUAGE, include_adult: 'false' },
  );
  return results[0] ?? null;
}

export interface TmdbPersonHit {
  id: number;
  name: string;
  profile_path: string | null;
  known_for_department?: string;
  popularity: number;
  known_for?: { title?: string; name?: string; media_type?: string }[];
}

/** Autocomplétion de personnes (acteurs, réalisateurs), les plus connues d'abord. */
export async function searchTmdbPeople(query: string, limit = 10): Promise<TmdbPersonHit[]> {
  const { results } = await request<{ results: TmdbPersonHit[] }>('/search/person', {
    query,
    language: LANGUAGE,
    include_adult: 'false',
  });
  return (results ?? [])
    .filter((p) => p.known_for_department === 'Acting' || p.known_for_department === 'Directing' || p.profile_path)
    .sort((a, b) => b.popularity - a.popularity)
    .slice(0, limit);
}

/** « Top Gun, Mission: Impossible » : œuvres connues d'une personne. */
export function knownForLabel(person: Pick<TmdbPersonHit, 'known_for'>, max = 2): string {
  return (person.known_for ?? [])
    .map((k) => k.title ?? k.name)
    .filter((t): t is string => !!t)
    .slice(0, max)
    .join(', ');
}

/** Bande-annonce YouTube préférée : officielle FR, puis officielle EN, puis n'importe laquelle. */
export function pickTrailer(videos: TmdbVideo[] | undefined): string | undefined {
  const youtube = (videos ?? []).filter((v) => v.site === 'YouTube');
  const score = (v: TmdbVideo) =>
    (v.type === 'Trailer' ? 4 : v.type === 'Teaser' ? 2 : 0) +
    (v.iso_639_1 === 'fr' ? 2 : 0) +
    (v.official ? 1 : 0);
  return youtube.sort((a, b) => score(b) - score(a))[0]?.key;
}

// --- Bandes-annonces dans la langue préférée -----------------------------------

export type TrailerLanguagePref = 'fr' | 'en' | 'original';

export interface TrailerPick {
  youtubeId: string;
  /** Langue de la vidéo (ISO 639-1). */
  language: string;
  /** Langue originale de l'œuvre (pour distinguer VO / doublage). */
  originalLanguage?: string;
  /** Trouvée dans la langue demandée (sinon : repli anglais). */
  preferred: boolean;
}

const LOCALES: Record<string, string> = { fr: 'fr-FR', en: 'en-US' };

/** Meilleure vidéo YouTube : bande-annonce officielle, puis bande-annonce, puis teaser. */
function bestVideo(videos: TmdbVideo[], language: string): TmdbVideo | undefined {
  const score = (v: TmdbVideo) => (v.type === 'Trailer' ? 4 : v.type === 'Teaser' ? 1 : -10) + (v.official ? 2 : 0);
  return videos
    .filter((v) => v.site === 'YouTube' && (!v.iso_639_1 || v.iso_639_1 === language) && score(v) > 0)
    .sort((a, b) => score(b) - score(a))[0];
}

async function videosIn(kind: 'movie' | 'tv', id: number, language: string): Promise<TmdbVideo[]> {
  const { results } = await request<{ results: TmdbVideo[] }>(`/${kind}/${id}/videos`, {
    language: LOCALES[language] ?? language,
  });
  return results ?? [];
}

/**
 * `/movie/{id}/videos` ou `/tv/{id}/videos` interrogé d'abord dans la langue
 * choisie (fr-FR par défaut), en privilégiant les bandes-annonces officielles
 * YouTube ; l'anglais (en-US) n'est utilisé qu'en repli.
 */
export async function getTmdbTrailer(
  kind: 'movie' | 'tv',
  id: number,
  pref: TrailerLanguagePref,
): Promise<TrailerPick | null> {
  const details = await (kind === 'movie' ? getTmdbMovie(id) : getTmdbTv(id)).catch(() => null);
  const originalLanguage = details?.original_language || undefined;
  const wanted = pref === 'original' ? (originalLanguage ?? 'en') : pref;

  const first = bestVideo(await videosIn(kind, id, wanted), wanted);
  if (first) return { youtubeId: first.key, language: wanted, originalLanguage, preferred: true };
  if (wanted !== 'en') {
    const fallback = bestVideo(await videosIn(kind, id, 'en'), 'en');
    if (fallback) return { youtubeId: fallback.key, language: 'en', originalLanguage, preferred: false };
  }
  return null;
}

/** « FR » pour le français, « VO » pour la langue originale, sinon le code (« EN »). */
export function trailerLanguageTag(pick: Pick<TrailerPick, 'language' | 'originalLanguage'>): string {
  if (pick.language === 'fr') return 'FR';
  if (pick.language === pick.originalLanguage) return 'VO';
  return pick.language.toUpperCase();
}

// --- Découverte (accueil « À la une », recommandations) ------------------------

/** Élément d'une liste TMDB (tendances, recommandations). */
export interface TmdbListItem {
  id: number;
  media_type?: 'movie' | 'tv' | 'person';
  title?: string;
  original_title?: string;
  name?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  overview?: string;
  poster_path: string | null;
  backdrop_path: string | null;
  vote_average?: number;
  popularity: number;
  genre_ids?: number[];
  original_language?: string;
}

/** Genres TMDB (films et séries) en français : identifiants stables de l'API. */
export const TMDB_GENRE_NAMES: Record<number, string> = {
  28: 'Action',
  12: 'Aventure',
  16: 'Animation',
  35: 'Comédie',
  80: 'Crime',
  99: 'Documentaire',
  18: 'Drame',
  10751: 'Familial',
  14: 'Fantastique',
  36: 'Histoire',
  27: 'Horreur',
  10402: 'Musique',
  9648: 'Mystère',
  10749: 'Romance',
  878: 'Science-Fiction',
  10770: 'Téléfilm',
  53: 'Thriller',
  10752: 'Guerre',
  37: 'Western',
  10759: 'Action & Aventure',
  10762: 'Enfants',
  10763: 'Info',
  10764: 'Téléréalité',
  10765: 'Science-Fiction & Fantastique',
  10766: 'Feuilleton',
  10767: 'Talk-show',
  10768: 'Guerre & Politique',
};

/** Tendances de la semaine (films ou séries), avec le type de média renseigné. */
export async function getTmdbTrending(kind: 'movie' | 'tv', page = 1): Promise<TmdbListItem[]> {
  const { results } = await request<{ results: TmdbListItem[] }>(`/trending/${kind}/week`, {
    language: LANGUAGE,
    page,
  });
  return (results ?? []).map((r) => ({ ...r, media_type: kind }));
}

/** Recommandations TMDB pour un film ou une série. */
export async function getTmdbRecommendations(kind: 'movie' | 'tv', id: number): Promise<TmdbListItem[]> {
  const { results } = await request<{ results: TmdbListItem[] }>(`/${kind}/${id}/recommendations`, {
    language: LANGUAGE,
  });
  return (results ?? []).map((r) => ({ ...r, media_type: kind }));
}

// --- Mots-clés & découverte thématique (recherche IA) ----------------------------

export interface TmdbKeyword {
  id: number;
  name: string;
}

/**
 * Mots-clés TMDB pour une requête courte en anglais (`/search/keyword`) :
 * l'éventuelle correspondance exacte d'abord, puis les plus proches.
 */
export async function searchTmdbKeywords(query: string, limit = 2): Promise<TmdbKeyword[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const { results } = await request<{ results?: TmdbKeyword[] }>('/search/keyword', { query: q, page: 1 });
  const list = results ?? [];
  const exact = list.filter((k) => k.name.toLowerCase() === q);
  const close = list.filter((k) => k.name.toLowerCase() !== q && k.name.toLowerCase().includes(q));
  return [...exact, ...close].slice(0, limit);
}

export interface TmdbDiscoverParams {
  /** Identifiants de mots-clés, combinés en OU. */
  keywordIds?: number[];
  /** Identifiants de genres, combinés en ET. */
  genreIds?: number[];
  /** Langue originale ISO 639-1 (`ar`, `tr`…). */
  originalLanguage?: string;
  page?: number;
}

/** `/discover/movie` ou `/discover/tv` (FR, titres VO inclus), triés par popularité. */
export async function discoverTmdb(kind: 'movie' | 'tv', params: TmdbDiscoverParams): Promise<TmdbListItem[]> {
  const { results } = await request<{ results?: TmdbListItem[] }>(`/discover/${kind}`, {
    language: LANGUAGE,
    sort_by: 'popularity.desc',
    include_adult: 'false',
    page: params.page ?? 1,
    with_keywords: params.keywordIds?.length ? params.keywordIds.join('|') : undefined,
    with_genres: params.genreIds?.length ? params.genreIds.join(',') : undefined,
    with_original_language: params.originalLanguage,
  });
  return (results ?? []).map((r) => ({ ...r, media_type: kind }));
}
