/**
 * Découverte : accueil « À la une » (hero, lignes façon Netflix) et assistant
 * « Qu'est-ce qu'on regarde ce soir ? ».
 *
 * Règle absolue : tout ce qui est proposé provient du catalogue des playlists du
 * profil, et AUCUN contenu d'une catégorie verrouillée n'est jamais exposé (même
 * déverrouillée pendant la session : l'accueil reste « tout public »).
 */
import { getCategories } from './catalog';
import { findByLocalCast, getMediaIndex, matchCredit, type IndexedMedia, type MediaIndex } from './mediaIndex';
import { rememberTmdbRating } from './ratings';
import { languageSignals, matchesLanguage, type ContentLanguage } from './catalog/languageDetector';
import {
  getMovieDetails,
  getSeriesDetails,
  type MediaDetails,
  type SeriesDetails,
} from './metadata/mediaDetails';
import {
  getTmdbRecommendations,
  getTmdbTrending,
  hasTmdbKey,
  TMDB_GENRE_NAMES,
  tmdbImage,
  type TmdbCredit,
  type TmdbListItem,
} from './metadata/tmdb';
import { getCategoryLocks, getCategoryLockState } from '@/storage/categoryLockRepository';
import { listPlaylists } from '@/storage/playlistRepository';
import {
  parseProgressKey,
  progressKey,
  progressRatio,
  type ProgressMap,
  type ProgressMeta,
} from '@/storage/progressRepository';
import type { CatalogItem, Category, ContentKind, LibraryItem, Playlist } from '@/types/models';
import { normalizeForMatch, parseYear, splitPeople } from '@/utils/mediaTitle';

// --- Ambiances (genres simplifiés) ------------------------------------------------

export type Mood = 'action' | 'comedy' | 'scifi' | 'drama' | 'family' | 'documentary';

export const MOOD_LABELS: Record<Mood, string> = {
  action: 'Action & Suspense',
  comedy: 'Comédie',
  scifi: 'Science-Fiction & Fantastique',
  drama: 'Drame & Émotion',
  family: 'Famille & Animation',
  documentary: 'Documentaire',
};

/** Mots-clés FR / EN reconnus dans les genres et les noms de catégories. */
const MOOD_PATTERNS: Record<Mood, RegExp> = {
  action:
    /action|aventure|adventure|thriller|suspense|policier|crime|polar|guerre|\bwar\b|western|espionnage|\bspy\b|myst[eè]re|mystery|arts? martiaux|martial/i,
  comedy: /com[eé]d|comedy|humou?r|sitcom|parodie/i,
  scifi: /science[- ]?fiction|sci[- ]?fi|\bsf\b|fantastique|fantasy|super[- ]?h[eé]ro|surnaturel|supernatural|horreur|horror|marvel/i,
  drama: /drame|drama|romance|romanti|biopic|biograph|histoire|history|historique|m[eé]lodrame/i,
  family: /famil|animation|anim[eé]|dessins? anim|cartoon|\bkids?\b|enfant|jeunesse|disney|pixar|dreamworks/i,
  documentary: /document|\bdocu|reportage|\bnature\b/i,
};

export function detectMoods(text: string): Mood[] {
  if (!text) return [];
  return (Object.keys(MOOD_PATTERNS) as Mood[]).filter((m) => MOOD_PATTERNS[m].test(text));
}

const HD_PATTERN = /\b(4k|uhd|2160p?|fhd|1080p?|hdr(10)?|hd)\b/i;

// --- Catalogue du profil ------------------------------------------------------------

export interface DiscoveryItem {
  /** `${playlistId}:${kind}:${id}` */
  key: string;
  playlist: Playlist;
  item: CatalogItem;
  kind: 'vod' | 'series';
  title: string;
  year?: number;
  /** Note sur 10 (playlist, ou TMDB si enrichi). */
  rating?: number;
  addedAt?: number;
  genres: string[];
  overview?: string;
  backdrop?: string;
  poster?: string;
  tmdbId?: number;
  durationMin?: number;
  trailerYoutubeId?: string;
  categoryName: string;
  hd: boolean;
  castKeys: string[];
  /** Ambiances reconnues (genres + nom de catégorie). */
  moods: Mood[];
}

export interface DiscoveryCatalog {
  /** Change si les playlists, les verrous ou le contenu changent. */
  signature: string;
  items: DiscoveryItem[];
  byKey: Map<string, DiscoveryItem>;
  playlists: Playlist[];
  indexes: Map<string, MediaIndex>;
  /** Catégorie accessible sur l'accueil (non verrouillée) ? */
  isAllowed: (playlistId: string, kind: ContentKind, categoryId: string) => boolean;
  categoryName: (playlistId: string, kind: ContentKind, categoryId: string) => string;
}

export const itemKey = (playlistId: string, kind: ContentKind, id: string) => `${playlistId}:${kind}:${id}`;

const moodsOf = (genres: string[], categoryName: string) => detectMoods([...genres, categoryName].join(' '));

function toDiscoveryItem(playlist: Playlist, e: IndexedMedia, categoryName: string): DiscoveryItem {
  const genres = splitPeople(e.genreText);
  return {
    key: itemKey(playlist.id, e.kind, e.item.id),
    playlist,
    item: e.item,
    kind: e.kind,
    title: e.title,
    year: e.year,
    rating: e.rating,
    addedAt: e.addedAt,
    genres,
    overview: e.overview,
    backdrop: e.backdrop,
    poster: e.item.logo,
    tmdbId: e.tmdbId,
    categoryName,
    hd: HD_PATTERN.test(e.item.name) || HD_PATTERN.test(categoryName),
    castKeys: e.castKeys,
    moods: moodsOf(genres, categoryName),
  };
}

/** Éléments par playlist, réutilisés tant que l'index et les verrous sont identiques. */
const playlistItemsCache = new Map<string, { index: MediaIndex; locksSignature: string; items: DiscoveryItem[] }>();

/** Progression du chargement : playlists prêtes (indexées ou ignorées) sur le total. */
export type CatalogProgress = (ready: number, total: number) => void;

/**
 * Films et séries de toutes les playlists du profil, catégories verrouillées exclues.
 * L'ordre (éléments, index) suit TOUJOURS l'ordre des playlists du profil, jamais
 * l'ordre d'arrivée des chargements : lignes et tendances identiques d'un lancement
 * à l'autre, quelle que soit la playlist la plus rapide.
 */
export async function loadDiscoveryCatalog(profileId: string, onProgress?: CatalogProgress): Promise<DiscoveryCatalog> {
  const playlists = await listPlaylists(profileId);
  const perPlaylist: (DiscoveryItem[] | undefined)[] = playlists.map(() => undefined);
  const perIndex: (MediaIndex | undefined)[] = playlists.map(() => undefined);
  const categoryNames = new Map<string, string>();
  const locked = new Set<string>();
  const signatures: string[] = [];
  let ready = 0;
  onProgress?.(0, playlists.length);

  await Promise.all(
    playlists.map(async (playlist, position) => {
      try {
        const [overrides, live, vod, series] = await Promise.all([
          getCategoryLocks(profileId, playlist.id),
          getCategories(playlist, 'live').catch(() => [] as Category[]),
          getCategories(playlist, 'vod').catch(() => [] as Category[]),
          getCategories(playlist, 'series').catch(() => [] as Category[]),
        ]);
        for (const c of [...live, ...vod, ...series]) {
          const k = itemKey(playlist.id, c.kind, c.id);
          categoryNames.set(k, c.name);
          if (getCategoryLockState(c, overrides).locked) locked.add(k);
        }
        // Verrous explicites sur des catégories absentes de la liste (renommées…).
        for (const [k, isLocked] of Object.entries(overrides)) {
          if (isLocked) locked.add(`${playlist.id}:${k}`);
        }

        const index = await getMediaIndex(playlist);
        perIndex[position] = index;
        const locksSignature = `${playlist.name}|${[...locked].filter((k) => k.startsWith(`${playlist.id}:`)).sort().join(',')}`;
        const cached = playlistItemsCache.get(playlist.id);
        let own: DiscoveryItem[];
        if (cached && cached.index === index && cached.locksSignature === locksSignature) {
          own = cached.items;
        } else {
          own = [];
          for (const e of index.entries) {
            const catKey = itemKey(playlist.id, e.kind, e.item.categoryId);
            if (locked.has(catKey)) continue;
            own.push(toDiscoveryItem(playlist, e, categoryNames.get(catKey) ?? ''));
          }
          playlistItemsCache.set(playlist.id, { index, locksSignature, items: own });
        }
        signatures.push(`${playlist.id}#${own.length}#${locksSignature}`);
        perPlaylist[position] = own;
      } catch (error) {
        console.warn(`[discovery] playlist ${playlist.name} ignorée`, error);
      } finally {
        onProgress?.(++ready, playlists.length);
      }
    }),
  );

  const items = perPlaylist.flatMap((own) => own ?? []);
  const indexes = new Map<string, MediaIndex>();
  playlists.forEach((p, i) => {
    const index = perIndex[i];
    if (index) indexes.set(p.id, index);
  });

  return {
    signature: signatures.sort().join('|') + `|live:${[...locked].filter((k) => k.includes(':live:')).sort().join(',')}`,
    items,
    byKey: new Map(items.map((i) => [i.key, i])),
    playlists,
    indexes,
    isAllowed: (playlistId, kind, categoryId) =>
      playlists.some((p) => p.id === playlistId) && !locked.has(itemKey(playlistId, kind, categoryId)),
    categoryName: (playlistId, kind, categoryId) => categoryNames.get(itemKey(playlistId, kind, categoryId)) ?? '',
  };
}

// --- Fiches détaillées (cache de session) ---------------------------------------------

const detailsCache = new Map<string, Promise<MediaDetails | SeriesDetails>>();

/** Fiche complète (Xtream + TMDB), mémorisée pour la session. */
export function getDetails(d: Pick<DiscoveryItem, 'key' | 'playlist' | 'item'>): Promise<MediaDetails | SeriesDetails> {
  let pending = detailsCache.get(d.key);
  if (!pending) {
    pending =
      d.item.kind === 'series' && d.playlist.type === 'xtream'
        ? getSeriesDetails(d.playlist, d.item)
        : getMovieDetails(d.playlist, d.item);
    detailsCache.set(d.key, pending);
    pending
      .then((details) => {
        resolvedDetails.set(d.key, details);
        if (details.enriched) rememberTmdbRating(d.key, details.rating);
      })
      .catch(() => detailsCache.delete(d.key));
  }
  return pending;
}

/** Fiches déjà chargées pendant la session (lecture synchrone, sans réseau). */
const resolvedDetails = new Map<string, MediaDetails | SeriesDetails>();

/** Fiche en cache (synopsis, genres TMDB…), ou `undefined` si jamais ouverte. */
export const getCachedDetails = (key: string): MediaDetails | SeriesDetails | undefined => resolvedDetails.get(key);

/** Signaux de langue d'un titre : tags du nom brut et de la catégorie IPTV. */
export const itemLanguageSignals = (item: Pick<DiscoveryItem, 'item' | 'categoryName'>) =>
  languageSignals(item.item.name, item.categoryName);

/**
 * Le titre est-il disponible dans cette langue ? Tags IPTV, sinon langue
 * originale TMDB (fiche en cache, ou `originalLanguage` fourni par `/discover`).
 * Langue inconnue : écarté (filtre strict).
 */
export function itemMatchesLanguage(item: DiscoveryItem, language: ContentLanguage, originalLanguage?: string): boolean {
  const original = originalLanguage ?? getCachedDetails(item.key)?.originalLanguage;
  return matchesLanguage(itemLanguageSignals(item), language, original);
}

/** Complète un élément avec sa fiche (backdrop, synopsis, durée, genres, note…). */
export function withDetails(item: DiscoveryItem, details: MediaDetails): DiscoveryItem {
  return {
    ...item,
    title: details.title || item.title,
    year: details.year ?? item.year,
    rating: details.rating ?? item.rating,
    genres: details.genres.length > 0 ? details.genres : item.genres,
    overview: details.overview ?? item.overview,
    backdrop: details.backdrop ?? item.backdrop,
    poster: details.poster ?? item.poster,
    tmdbId: details.tmdbId ?? item.tmdbId,
    durationMin: details.durationMin ?? item.durationMin,
    trailerYoutubeId: details.trailerYoutubeId ?? item.trailerYoutubeId,
    // Union : genres TMDB de la fiche + genres déjà connus (playlist, catégorie).
    moods: [...new Set([...item.moods, ...moodsOf(details.genres, item.categoryName)])],
  };
}

// --- TMDB : tendances croisées avec le catalogue ---------------------------------------

function fromTmdb(item: DiscoveryItem, t: TmdbListItem): DiscoveryItem {
  rememberTmdbRating(item.key, t.vote_average);
  const genres = (t.genre_ids ?? []).map((id) => TMDB_GENRE_NAMES[id]).filter((g): g is string => !!g);
  return {
    ...item,
    year: parseYear(t.release_date ?? t.first_air_date) ?? item.year,
    rating: t.vote_average && t.vote_average > 0 ? Math.round(t.vote_average * 10) / 10 : item.rating,
    genres: genres.length > 0 ? genres : item.genres,
    overview: t.overview || item.overview,
    backdrop: tmdbImage(t.backdrop_path, 'w780') ?? item.backdrop,
    poster: tmdbImage(t.poster_path, 'w342') ?? item.poster,
    tmdbId: t.id,
    moods: genres.length > 0 ? moodsOf(genres, item.categoryName) : item.moods,
  };
}

/**
 * Croise une liste TMDB avec TOUTES les playlists autorisées : clé du titre
 * local → élément TMDB correspondant (ID TMDB, sinon titre FR / VO + année).
 */
export function matchTmdbInCatalog(catalog: DiscoveryCatalog, list: TmdbListItem[]): Map<string, TmdbListItem> {
  const out = new Map<string, TmdbListItem>();
  for (const t of list) {
    for (const [playlistId, index] of catalog.indexes) {
      const match = matchCredit(index, t);
      if (!match) continue;
      const key = itemKey(playlistId, match.kind, match.item.id);
      if (catalog.byKey.has(key) && !out.has(key)) out.set(key, t);
    }
  }
  return out;
}

// --- Fusion multi-playlists (dédoublonnage stable) --------------------------------------

/** Identité d'une œuvre toutes playlists confondues : ID TMDB, sinon titre normalisé. */
export function mediaIdentity(d: Pick<DiscoveryItem, 'kind' | 'title' | 'tmdbId'>): string {
  return d.tmdbId ? `${d.kind}:tmdb:${d.tmdbId}` : `${d.kind}:t:${normalizeForMatch(d.title)}`;
}

/** Rang de chaque playlist dans l'ordre du profil (source principale = 0). */
const playlistRanks = (catalog: Pick<DiscoveryCatalog, 'playlists'>) =>
  new Map(catalog.playlists.map((p, i) => [p.id, i]));

/** Meilleure source : HD / 4K d'abord, puis la playlist la plus haute dans l'ordre du profil. */
function betterSource(a: DiscoveryItem, b: DiscoveryItem, ranks: Map<string, number>): DiscoveryItem {
  if (a.hd !== b.hd) return a.hd ? a : b;
  return (ranks.get(b.playlist.id) ?? 99) < (ranks.get(a.playlist.id) ?? 99) ? b : a;
}

/**
 * Une seule carte par œuvre (même film dans deux playlists) : la place est celle de la
 * première occurrence, la source retenue la meilleure (`betterSource`). Déterministe.
 */
export function dedupeAcrossPlaylists(catalog: Pick<DiscoveryCatalog, 'playlists'>, list: DiscoveryItem[]): DiscoveryItem[] {
  const ranks = playlistRanks(catalog);
  const slots = new Map<string, number>();
  const out: DiscoveryItem[] = [];
  for (const d of list) {
    const id = mediaIdentity(d);
    const slot = slots.get(id);
    if (slot === undefined) {
      slots.set(id, out.length);
      out.push(d);
    } else {
      out[slot] = betterSource(out[slot], d, ranks);
    }
  }
  return out;
}

/**
 * Tendances : chaque titre TMDB est cherché dans TOUTES les playlists autorisées
 * (ou dans la seule `onlyPlaylistId`)
 * (meilleure source retenue, playlist d'origine conservée pour la lecture), puis
 * dédoublonné par ID TMDB / titre normalisé. L'ordre est celui de `list`.
 */
export function matchTrending(catalog: DiscoveryCatalog, list: TmdbListItem[], onlyPlaylistId?: string): DiscoveryItem[] {
  if (catalog.items.length === 0 || list.length === 0) return [];
  const ranks = playlistRanks(catalog);
  const out: DiscoveryItem[] = [];
  for (const t of list) {
    let best: DiscoveryItem | undefined;
    for (const [playlistId, index] of catalog.indexes) {
      // Filtre « une seule playlist » : seuls ses titres (aucun rechargement du catalogue).
      if (onlyPlaylistId && playlistId !== onlyPlaylistId) continue;
      const match = matchCredit(index, t);
      if (!match) continue;
      const found = catalog.byKey.get(itemKey(playlistId, match.kind, match.item.id));
      if (found) best = best ? betterSource(best, found, ranks) : found;
    }
    if (best) out.push(fromTmdb(best, t));
  }
  return dedupeAcrossPlaylists(catalog, out);
}

/**
 * Tendances TMDB de la semaine (films + séries), indépendantes du catalogue : triées
 * par popularité décroissante puis ID (ordre stable). Vide sans clé TMDB.
 */
export async function fetchTrendingList(): Promise<TmdbListItem[]> {
  if (!(await hasTmdbKey())) return [];
  const pages = await Promise.all(
    [
      getTmdbTrending('movie', 1),
      getTmdbTrending('tv', 1),
      getTmdbTrending('movie', 2),
      getTmdbTrending('tv', 2),
      getTmdbTrending('movie', 3),
    ].map((p) => p.catch(() => [] as TmdbListItem[])),
  );
  const seen = new Set<string>();
  return pages
    .flat()
    .filter((t) => {
      const id = `${t.media_type}:${t.id}`;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0) || a.id - b.id);
}

/** Tendances TMDB de la semaine disponibles dans le catalogue (vide sans clé TMDB). */
export async function getTrending(catalog: DiscoveryCatalog): Promise<DiscoveryItem[]> {
  if (catalog.items.length === 0) return [];
  return matchTrending(catalog, await fetchTrendingList());
}

// --- Lignes de l'accueil -----------------------------------------------------------------

const ROW_SIZE = 20;
const currentYear = () => new Date().getFullYear();

/**
 * Derniers ajouts (`added` Xtream, du plus récent au plus ancien) ; M3U : fin
 * de playlist = ajouts récents. `kind` : uniquement les films ou les séries.
 */
export function latestAdded(catalog: DiscoveryCatalog, limit = ROW_SIZE, kind?: 'vod' | 'series'): DiscoveryItem[] {
  const pool = kind ? catalog.items.filter((i) => i.kind === kind) : catalog.items;
  const dated = pool.filter((i) => i.addedAt);
  if (dated.length > 0) {
    const sorted = [...dated].sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0) || a.key.localeCompare(b.key));
    return dedupeAcrossPlaylists(catalog, sorted).slice(0, limit);
  }
  // M3U : fin de chaque playlist = ajouts récents, entrelacés playlist par playlist.
  const tails = catalog.playlists.map((p) =>
    pool
      .filter((i) => i.playlist.id === p.id)
      .slice(-limit * 2)
      .reverse(),
  );
  const interleaved: DiscoveryItem[] = [];
  for (let i = 0; i < limit * 2; i++) for (const tail of tails) if (tail[i]) interleaved.push(tail[i]);
  return dedupeAcrossPlaylists(catalog, interleaved).slice(0, limit);
}

/** Tendances TMDB d'un seul type (films OU séries), déjà croisées avec le catalogue. */
export function trendingOf(trending: DiscoveryItem[], kind: 'vod' | 'series', limit = ROW_SIZE): DiscoveryItem[] {
  return trending.filter((t) => t.kind === kind).slice(0, limit);
}

/** Hero : 5 tendances avec visuel, sinon les derniers ajouts HD / 4K. */
export function pickHero(catalog: DiscoveryCatalog, trending: DiscoveryItem[]): DiscoveryItem[] {
  const fromTrending = trending.filter((t) => t.backdrop).slice(0, 5);
  if (fromTrending.length >= 3) return fromTrending;
  const latest = latestAdded(catalog, 60);
  const hd = latest.filter((i) => i.hd);
  const picks = [...fromTrending, ...hd, ...latest];
  return picks.filter((p, i) => picks.findIndex((q) => q.key === p.key) === i).slice(0, 5);
}

/** Tendances & meilleures sorties : triées par note puis par année. `kind` : films OU séries. */
export function bestReleases(
  catalog: DiscoveryCatalog,
  allTrending: DiscoveryItem[],
  kind?: 'vod' | 'series',
): DiscoveryItem[] {
  const trending = kind ? allTrending.filter((t) => t.kind === kind) : allTrending;
  // Départage final par clé : ordre identique quel que soit l'ordre de chargement.
  const byRatingThenYear = (a: DiscoveryItem, b: DiscoveryItem) =>
    (b.rating ?? 0) - (a.rating ?? 0) || (b.year ?? 0) - (a.year ?? 0) || a.key.localeCompare(b.key);
  if (trending.length >= 6) return dedupeAcrossPlaylists(catalog, [...trending].sort(byRatingThenYear)).slice(0, ROW_SIZE);
  const rated = catalog.items.filter((i) => i.rating && (!kind || i.kind === kind));
  const recent = rated.filter((i) => i.year && i.year >= currentYear() - 2);
  const pool = recent.length >= 10 ? recent : rated;
  return dedupeAcrossPlaylists(catalog, [...trending, ...[...pool].sort(byRatingThenYear)]).slice(0, ROW_SIZE);
}

export interface ContinueItem {
  key: string;
  playlist: Playlist;
  kind: 'vod' | 'episode';
  id: string;
  title: string;
  subtitle?: string;
  logo?: string;
  ratio: number;
  meta: ProgressMeta;
}

/** Films / épisodes commencés et non terminés, du plus récent au plus ancien. */
export function continueWatching(catalog: DiscoveryCatalog, progress: ProgressMap): ContinueItem[] {
  const out: ContinueItem[] = [];
  const entries = Object.entries(progress).sort(([, a], [, b]) => b.updatedAt - a.updatedAt);
  const seenSeries = new Set<string>();
  for (const [key, p] of entries) {
    if (out.length >= ROW_SIZE) break;
    const ratio = progressRatio(p);
    if (p.finished || ratio < 0.02 || ratio >= 0.92) continue;
    const parsed = parseProgressKey(key);
    const playlist = parsed && catalog.playlists.find((pl) => pl.id === parsed.playlistId);
    if (!parsed || !playlist) continue;

    const fromCatalog = parsed.kind === 'vod' ? catalog.byKey.get(itemKey(playlist.id, 'vod', parsed.id)) : undefined;
    const meta: ProgressMeta | undefined =
      p.meta ??
      (fromCatalog && {
        title: fromCatalog.title,
        logo: fromCatalog.poster,
        categoryId: fromCatalog.item.categoryId,
        extension: fromCatalog.item.extension,
      });
    if (!meta) continue;
    const kind: ContentKind = parsed.kind === 'vod' ? 'vod' : 'series';
    if (!catalog.isAllowed(playlist.id, kind, meta.categoryId)) continue;
    // Une seule carte par série (l'épisode le plus récent).
    if (meta.seriesId) {
      const seriesKey = `${playlist.id}:${meta.seriesId}`;
      if (seenSeries.has(seriesKey)) continue;
      seenSeries.add(seriesKey);
    }
    const episodeLabel = meta.seriesTitle ? meta.title.replace(`${meta.seriesTitle} · `, '') : undefined;
    out.push({
      key,
      playlist,
      kind: parsed.kind,
      id: parsed.id,
      title: meta.seriesTitle ?? meta.title,
      subtitle: episodeLabel ?? `Reste ${Math.max(1, Math.round((p.duration - p.position) / 60))} min`,
      logo: meta.logo ?? fromCatalog?.poster,
      ratio,
      meta,
    });
  }
  return out;
}

export interface LiveShortcut {
  key: string;
  playlist: Playlist;
  item: LibraryItem;
  favorite: boolean;
}

/** Chaînes favorites puis récentes (accès direct au zapping). */
export function liveShortcuts(
  catalog: DiscoveryCatalog,
  favorites: LibraryItem[],
  history: LibraryItem[],
): LiveShortcut[] {
  const out: LiveShortcut[] = [];
  const seen = new Set<string>();
  const add = (item: LibraryItem, favorite: boolean) => {
    if (item.kind !== 'live' || out.length >= ROW_SIZE) return;
    const key = itemKey(item.playlistId, 'live', item.itemId);
    const playlist = catalog.playlists.find((p) => p.id === item.playlistId);
    if (seen.has(key) || !playlist || !catalog.isAllowed(item.playlistId, 'live', item.categoryId ?? '')) return;
    seen.add(key);
    out.push({ key, playlist, item, favorite });
  };
  favorites.forEach((f) => add(f, true));
  history.forEach((h) => add(h, false));
  return out;
}

/** « Ma Liste » : films et séries en favoris, encore présents et autorisés. */
export function myList(catalog: DiscoveryCatalog, favorites: LibraryItem[]): DiscoveryItem[] {
  return favorites
    .filter((f) => f.kind !== 'live')
    .map((f) => catalog.byKey.get(itemKey(f.playlistId, f.kind, f.itemId)))
    .filter((i): i is DiscoveryItem => !!i)
    .slice(0, ROW_SIZE);
}

/** Dernier film / série vu ou mis en favori, présent dans le catalogue autorisé. */
export function pickSeed(
  catalog: DiscoveryCatalog,
  history: LibraryItem[],
  favorites: LibraryItem[],
): DiscoveryItem | null {
  for (const entry of [...history, ...favorites]) {
    if (entry.kind === 'live') continue;
    const found = catalog.byKey.get(itemKey(entry.playlistId, entry.kind, entry.itemId));
    if (found) return found;
  }
  return null;
}

/** Titres similaires : recommandations TMDB, complétées par genres / casting / catégorie. */
export async function similarTo(
  catalog: DiscoveryCatalog,
  seed: DiscoveryItem,
  progress: ProgressMap,
): Promise<DiscoveryItem[]> {
  const details = await getDetails(seed).catch(() => null);
  const enrichedSeed = details ? withDetails(seed, details) : seed;
  const watched = (i: DiscoveryItem) =>
    i.kind === 'vod' && progressRatio(progress[progressKey(i.playlist.id, 'vod', i.item.id)]) >= 0.9;

  let fromTmdb: DiscoveryItem[] = [];
  if (enrichedSeed.tmdbId && (await hasTmdbKey())) {
    const recs = await getTmdbRecommendations(seed.kind === 'vod' ? 'movie' : 'tv', enrichedSeed.tmdbId).catch(
      () => [] as TmdbListItem[],
    );
    fromTmdb = matchTrending(catalog, recs);
  }

  const seedMoods = new Set(enrichedSeed.moods);
  const seedCast = new Set([
    ...seed.castKeys,
    ...(details ? [...details.cast, ...details.directors].map((p) => normalizeForMatch(p.name)) : []),
  ]);
  const scored = catalog.items
    .filter((i) => i.key !== seed.key)
    .map((i) => {
      const moodScore = i.moods.filter((m) => seedMoods.has(m)).length * 3;
      const castScore = i.castKeys.filter((c) => seedCast.has(c)).length * 2;
      const categoryScore = i.item.categoryId === seed.item.categoryId && i.playlist.id === seed.playlist.id ? 1.5 : 0;
      return { i, score: moodScore + castScore + categoryScore + (i.rating ?? 5) / 10 };
    })
    .filter((s) => s.score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, ROW_SIZE * 2)
    .map((s) => s.i);

  return [...fromTmdb, ...scored]
    .filter((p, i, all) => p.key !== seed.key && !watched(p) && all.findIndex((q) => q.key === p.key) === i)
    .slice(0, ROW_SIZE);
}

// --- « Surprends-moi » -------------------------------------------------------------------

/** Période de sortie (année TMDB, sinon extraite du titre). */
export type Period = 'any' | 'new' | 'recent' | '2010s' | '2000s' | 'classic';

export const PERIOD_LABELS: Record<Period, string> = {
  any: 'Toutes périodes',
  new: 'Nouveautés (2024–2026)',
  recent: 'Récent (2020–2023)',
  '2010s': 'Années 2010',
  '2000s': 'Années 2000',
  classic: 'Classiques / Ancien (avant 2000)',
};

/** Bornes incluses ; `new` reste ouvert vers le futur. */
const PERIOD_RANGES: Record<Exclude<Period, 'any'>, [number, number]> = {
  new: [2024, Infinity],
  recent: [2020, 2023],
  '2010s': [2010, 2019],
  '2000s': [2000, 2009],
  classic: [-Infinity, 1999],
};

/** Année dans la période (année inconnue : exclue dès qu'une période est choisie). */
export function inPeriod(year: number | undefined, period: Period): boolean {
  if (period === 'any') return true;
  if (!year) return false;
  const [min, max] = PERIOD_RANGES[period];
  return year >= min && year <= max;
}

/** Genres pouvant être exclus (« pas de films qui font peur »). */
export type ExcludedGenre = 'horror' | 'thriller';

export const EXCLUDED_GENRE_LABELS: Record<ExcludedGenre, string> = {
  horror: 'Horreur / épouvante',
  thriller: 'Thriller',
};

const EXCLUDED_PATTERNS: Record<ExcludedGenre, RegExp> = {
  horror: /horr|[eé]pouvante|slasher|zombie|terreur|gore|frisson|\bpeur\b/i,
  thriller: /thriller|suspense/i,
};

/** Genre exclu présent dans les genres TMDB / playlist ou le nom de catégorie. */
export function hasExcludedGenre(item: Pick<DiscoveryItem, 'genres' | 'categoryName'>, excluded: ExcludedGenre[]): boolean {
  if (excluded.length === 0) return false;
  const text = [...item.genres, item.categoryName].join(' ');
  return excluded.some((g) => EXCLUDED_PATTERNS[g].test(text));
}

/** Personne choisie dans « Avec l'acteur… » et titres du catalogue où elle figure. */
export interface PersonFilter {
  id: number;
  name: string;
  photo?: string;
  keys: Set<string>;
}

export interface SurpriseFilters {
  format: 'vod' | 'series' | 'any';
  period: Period;
  /** Genres à écarter systématiquement. */
  excluded: ExcludedGenre[];
  /** Acteur / réalisateur imposé (null : tous). */
  person: PersonFilter | null;
  /** Genres cochés ; vide = « Tous ». */
  moods: Mood[];
  /**
   * `all` (défaut) : intersection stricte, le titre doit posséder TOUS les genres
   * cochés. `any` : élargissement, au moins un des genres.
   */
  moodMatch: 'all' | 'any';
  duration: 'short' | 'standard' | 'any';
  /** Langue audio (tags IPTV, sinon langue originale TMDB) ; `null` : toutes. */
  language: ContentLanguage | null;
}

/**
 * Le titre possède-t-il les genres demandés ? Ses genres combinent les genres
 * TMDB (si enrichi) et les mots-clés de sa catégorie Xtream / M3U.
 */
export function matchesMoods(item: Pick<DiscoveryItem, 'moods'>, filters: Pick<SurpriseFilters, 'moods' | 'moodMatch'>): boolean {
  if (filters.moods.length === 0) return true;
  return filters.moodMatch === 'any'
    ? filters.moods.some((m) => item.moods.includes(m))
    : filters.moods.every((m) => item.moods.includes(m));
}

/** Format, genres et films déjà vus (la durée n'est connue qu'au tirage, sur la fiche). */
function eligible(
  base: DiscoveryItem,
  item: DiscoveryItem,
  filters: SurpriseFilters,
  progress: ProgressMap,
): boolean {
  if (filters.format !== 'any' && base.kind !== filters.format) return false;
  if (base.kind === 'vod' && progressRatio(progress[progressKey(base.playlist.id, 'vod', base.item.id)]) >= 0.9) {
    return false;
  }
  if (filters.person && !filters.person.keys.has(base.key)) return false;
  if (filters.language && !itemMatchesLanguage(base, filters.language)) return false;
  if (!inPeriod(item.year, filters.period)) return false;
  if (hasExcludedGenre(item, filters.excluded)) return false;
  return matchesMoods(item, filters);
}

/**
 * Filmographie TMDB croisée avec le catalogue autorisé (toutes les playlists du
 * profil, catégories verrouillées exclues) + casting connu localement.
 * `matches` : crédit (`movie:123`) -> titre disponible ; `available` : tous les
 * titres disponibles où la personne figure (playlist préférée en premier).
 */
export function findPersonInCatalog(
  catalog: DiscoveryCatalog,
  credits: Pick<TmdbCredit, 'id' | 'media_type' | 'title' | 'original_title' | 'name' | 'original_name' | 'release_date' | 'first_air_date'>[],
  personName: string,
  preferredPlaylistId?: string,
): { matches: Map<string, DiscoveryItem>; available: DiscoveryItem[] } {
  const playlists = [...catalog.playlists].sort(
    (a, b) => Number(b.id === preferredPlaylistId) - Number(a.id === preferredPlaylistId),
  );
  const matches = new Map<string, DiscoveryItem>();
  const available = new Map<string, DiscoveryItem>();
  for (const c of credits) {
    for (const playlist of playlists) {
      const index = catalog.indexes.get(playlist.id);
      const m = index ? matchCredit(index, c) : undefined;
      const item = m ? catalog.byKey.get(itemKey(playlist.id, m.kind, m.item.id)) : undefined;
      if (!item) continue;
      if (!matches.has(`${c.media_type}:${c.id}`)) matches.set(`${c.media_type}:${c.id}`, item);
      available.set(item.key, item);
    }
  }
  for (const playlist of playlists) {
    const index = catalog.indexes.get(playlist.id);
    if (!index) continue;
    for (const m of findByLocalCast(index, playlist.id, personName)) {
      const item = catalog.byKey.get(itemKey(playlist.id, m.kind, m.item.id));
      if (item) available.set(item.key, item);
    }
  }
  const ordered = [...available.values()].sort(
    (a, b) => Number(b.playlist.id === preferredPlaylistId) - Number(a.playlist.id === preferredPlaylistId),
  );
  return { matches, available: ordered };
}

/** Nombre de titres correspondant aux critères (compteur en temps réel). */
export function countSurpriseMatches(
  catalog: DiscoveryCatalog,
  filters: SurpriseFilters,
  progress: ProgressMap,
  trending: DiscoveryItem[] = [],
): number {
  const trendingByKey = new Map(trending.map((t) => [t.key, t]));
  let count = 0;
  for (const base of catalog.items) {
    if (eligible(base, trendingByKey.get(base.key) ?? base, filters, progress)) count++;
  }
  return count;
}

/** Moins de 1 h 45, ou « standard » jusqu'à ~2 h 15. */
const MAX_MINUTES = { short: 105, standard: 135 } as const;
const MAX_DETAIL_CHECKS = 9;
const CHECK_BATCH = 3;

export interface Suggestion {
  item: DiscoveryItem;
  /** Fiche complète (épisodes pour une série Xtream). */
  details: MediaDetails | SeriesDetails | null;
}

/**
 * Tire une proposition :
 * 1. catalogue autorisé, filtré par format, sans les films déjà vus à plus de 90 %
 *    ni les titres déjà proposés ;
 * 2. genres cochés tous présents (intersection stricte) dans les genres TMDB / la
 *    catégorie, revérifiés sur la fiche ;
 * 3. tirage pondéré favorisant les mieux notés (et les tendances TMDB) ;
 * 4. vérification de la durée et du genre sur la fiche des meilleurs candidats.
 */
export async function pickSuggestion(
  catalog: DiscoveryCatalog,
  filters: SurpriseFilters,
  progress: ProgressMap,
  exclude: Set<string>,
  trending: DiscoveryItem[] = [],
): Promise<Suggestion | null> {
  const trendingByKey = new Map(trending.map((t) => [t.key, t]));
  const recentYear = currentYear() - 3;

  type Candidate = { item: DiscoveryItem; weight: number };
  const candidates: Candidate[] = [];
  for (const base of catalog.items) {
    if (exclude.has(base.key)) continue;
    const item = trendingByKey.get(base.key) ?? base;
    if (!eligible(base, item, filters, progress)) continue;
    const rating = item.rating ?? 5.5;
    const weight =
      rating * rating *
      (trendingByKey.has(base.key) ? 1.3 : 1) *
      (item.year && item.year >= recentYear ? 1.1 : 1) *
      (item.hd ? 1.05 : 1);
    candidates.push({ item, weight });
  }
  if (candidates.length === 0) return null;

  // Tirage pondéré sans remise (Efraimidis-Spirakis) parmi les 120 meilleurs.
  const ordered = [...candidates]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 120)
    .map((c) => ({ c, k: Math.pow(Math.random(), 1 / c.weight) }))
    .sort((a, b) => b.k - a.k)
    .map((x) => x.c)
    .slice(0, MAX_DETAIL_CHECKS);

  const maxMinutes = filters.duration === 'any' ? Infinity : MAX_MINUTES[filters.duration];
  let fallback: Suggestion | null = null;

  for (let i = 0; i < ordered.length; i += CHECK_BATCH) {
    const batch = ordered.slice(i, i + CHECK_BATCH);
    const checked = await Promise.all(
      batch.map(async (c) => {
        const details = await getDetails(c.item).catch(() => null);
        return { c, details };
      }),
    );
    for (const { c, details } of checked) {
      const item = details ? withDetails(c.item, details) : c.item;
      // La fiche peut révéler un genre exclu (genres TMDB) ou corriger l'année.
      if (hasExcludedGenre(item, filters.excluded) || !inPeriod(item.year ?? c.item.year, filters.period)) continue;
      // Langue originale révélée par la fiche TMDB (titres sans tag de langue).
      if (filters.language && !itemMatchesLanguage(c.item, filters.language, details?.originalLanguage)) continue;
      const suggestion: Suggestion = { item, details };
      const minutes = item.durationMin;
      const durationOk = maxMinutes === Infinity || (minutes !== undefined && minutes <= maxMinutes);
      // Les genres ont déjà été vérifiés (ET strict) : la fiche ne fait qu'en ajouter.
      if (durationOk) return suggestion;
      // Durée inconnue : acceptable en dernier recours.
      if (!fallback && minutes === undefined) fallback = suggestion;
    }
  }
  return fallback;
}

/** Quelques titres au hasard pour l'animation de tirage au sort. */
export function randomTitles(catalog: DiscoveryCatalog, count: number): DiscoveryItem[] {
  const out: DiscoveryItem[] = [];
  for (let i = 0; i < count && catalog.items.length > 0; i++) {
    out.push(catalog.items[Math.floor(Math.random() * catalog.items.length)]);
  }
  return out;
}
