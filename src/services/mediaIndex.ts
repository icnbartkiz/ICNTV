/**
 * Index local des films et séries d'une playlist, pour croiser une filmographie
 * (TMDB ou casting local) avec ce qui est réellement disponible.
 *
 * Sources de casting local :
 *  - `get_series` (Xtream) fournit le casting de chaque série dans la liste ;
 *  - `get_vod_streams` ne le fournit pas : on mémorise le casting des fiches
 *    déjà ouvertes (`registerLocalCast`).
 */
import { getXtreamClient, loadM3U } from './catalog';
import { withDiskCache } from './catalog/catalogDiskCache';
import { toNumber, xtreamStreamName } from './xtreamApi';
import type { TmdbCredit } from './metadata/tmdb';
import type { CatalogItem, Playlist } from '@/types/models';
import { forEachChunked, mapChunked } from '@/utils/chunked';
import { cleanMediaTitle, normalizeForMatch, parseYear, splitPeople } from '@/utils/mediaTitle';

/** Identité d'une source Xtream pour le cache disque (identifiants modifiés : cache vidé à l'édition). */
const xtreamSource = (playlist: Playlist) => `xtream:${playlist.id}:${playlist.type === 'xtream' ? playlist.serverUrl : ''}`;

export interface IndexedMedia {
  item: CatalogItem;
  kind: 'vod' | 'series';
  /** Titre nettoyé (sans préfixe pays, tags techniques ni année). */
  title: string;
  titleKey: string;
  year?: number;
  tmdbId?: number;
  /** Noms normalisés du casting connu localement. */
  castKeys: string[];
  /** Note sur 10 fournie par la playlist (Xtream). */
  rating?: number;
  /** Date d'ajout au catalogue (ms) : `added` (films) / `last_modified` (séries). */
  addedAt?: number;
  /** Genres bruts de la playlist (« Action, Thriller »). */
  genreText?: string;
  overview?: string;
  backdrop?: string;
}

export interface MediaIndex {
  entries: IndexedMedia[];
  byTmdb: Map<string, IndexedMedia>;
  byTitle: Map<string, IndexedMedia[]>;
}

const indexes = new Map<string, Promise<MediaIndex>>();
/** Toutes les chaînes d'une playlist (recherche globale). */
const liveIndexes = new Map<string, Promise<CatalogItem[]>>();
/** Casting mémorisé depuis les fiches ouvertes : clé `${playlistId}:${itemId}`. */
const localCast = new Map<string, string[]>();

export function registerLocalCast(playlistId: string, itemId: string, names: string[]) {
  if (names.length > 0) localCast.set(`${playlistId}:${itemId}`, names.map(normalizeForMatch));
}

export function clearMediaIndex(playlistId: string) {
  indexes.delete(playlistId);
  liveIndexes.delete(playlistId);
}

/** Toutes les chaînes TV de la playlist, en un seul appel (mis en cache pour la session). */
export function getLiveIndex(playlist: Playlist): Promise<CatalogItem[]> {
  let pending = liveIndexes.get(playlist.id);
  if (!pending) {
    pending = (async (): Promise<CatalogItem[]> => {
      if (playlist.type === 'm3u') {
        const { entries } = await loadM3U(playlist);
        return mapChunked(entries, (e): CatalogItem | undefined =>
          e.kind === 'live'
            ? { id: e.id, name: e.name, kind: 'live', categoryId: e.group, logo: e.logo, epgId: e.tvgId }
            : undefined,
        );
      }
      // Xtream : liste complète relue depuis le cache disque au démarrage.
      return withDiskCache({
        playlistId: playlist.id,
        name: 'live',
        source: xtreamSource(playlist),
        load: async () => {
          const client = await getXtreamClient(playlist);
          return mapChunked(
            await client.getLiveStreams(),
            (s): CatalogItem => ({
              id: String(s.stream_id),
              name: xtreamStreamName(s, s.stream_id),
              kind: 'live',
              categoryId: String(s.category_id ?? ''),
              logo: s.stream_icon || undefined,
              epgId: s.epg_channel_id || undefined,
            }),
          );
        },
        shouldCache: (list) => list.length > 0,
      });
    })();
    liveIndexes.set(playlist.id, pending);
    pending.catch(() => liveIndexes.delete(playlist.id));
  }
  return pending;
}

/** Index par TMDB / titre, construit par lots asynchrones (UI fluide). */
async function buildIndex(entries: IndexedMedia[]): Promise<MediaIndex> {
  const byTmdb = new Map<string, IndexedMedia>();
  const byTitle = new Map<string, IndexedMedia[]>();
  await forEachChunked(entries, (e) => {
    if (e.tmdbId) byTmdb.set(`${e.kind}:${e.tmdbId}`, e);
    const list = byTitle.get(e.titleKey);
    if (list) list.push(e);
    else byTitle.set(e.titleKey, [e]);
  });
  return { entries, byTmdb, byTitle };
}

function entry(item: CatalogItem, kind: 'vod' | 'series', extra: Partial<IndexedMedia> = {}): IndexedMedia {
  const { title, year } = cleanMediaTitle(item.name);
  return { item, kind, title, titleKey: normalizeForMatch(title), year, castKeys: [], ...extra };
}

/** Tous les films et séries de la playlist (chargé une fois par session). */
export function getMediaIndex(playlist: Playlist): Promise<MediaIndex> {
  let pending = indexes.get(playlist.id);
  if (!pending) {
    pending = (async () => {
      if (playlist.type === 'm3u') {
        const { entries } = await loadM3U(playlist);
        return buildIndex(
          await mapChunked(entries, (e) =>
            e.kind === 'vod' || e.kind === 'series'
              ? entry({ id: e.id, name: e.name, kind: e.kind, categoryId: e.group, logo: e.logo, streamUrl: e.url }, e.kind)
              : undefined,
          ),
        );
      }
      // Xtream : films et séries relus depuis le cache disque au démarrage (pas de
      // retéléchargement des listes complètes ni de nettoyage des titres).
      return buildIndex(
        await withDiskCache({
          playlistId: playlist.id,
          name: 'media',
          source: xtreamSource(playlist),
          load: () => loadXtreamMedia(playlist),
          // Liste vide : erreur réseau probable (requêtes en échec), jamais mise en cache.
          shouldCache: (list) => list.length > 0,
        }),
      );
    })();
    indexes.set(playlist.id, pending);
    pending.catch(() => indexes.delete(playlist.id));
  }
  return pending;
}

/** Films et séries d'un compte Xtream (titres nettoyés par lots). */
async function loadXtreamMedia(playlist: Playlist): Promise<IndexedMedia[]> {
      const client = await getXtreamClient(playlist);
      const [vods, series] = await Promise.all([
        client.getVodStreams().catch(() => []),
        client.getSeries().catch(() => []),
      ]);
      return [
        ...(await mapChunked(vods, (s) =>
          entry(
            {
              id: String(s.stream_id),
              name: xtreamStreamName(s, s.stream_id, 'Film'),
              kind: 'vod',
              categoryId: String(s.category_id ?? ''),
              logo: s.stream_icon || undefined,
              extension: s.container_extension || 'mp4',
            },
            'vod',
            {
              tmdbId: toNumber(s.tmdb ?? s.tmdb_id) ?? undefined,
              ...(parseYear(s.year) && { year: parseYear(s.year) }),
              rating: xtreamRating(s.rating, s.rating_5based),
              addedAt: toTimestamp(s.added),
            },
          ),
        )),
        ...(await mapChunked(series, (s) =>
          entry(
            {
              id: String(s.series_id),
              name: xtreamStreamName(s, s.series_id, 'Série'),
              kind: 'series',
              categoryId: String(s.category_id ?? ''),
              logo: s.cover || undefined,
            },
            'series',
            {
              tmdbId: toNumber(s.tmdb) ?? undefined,
              castKeys: splitPeople(s.cast).map(normalizeForMatch),
              rating: xtreamRating(s.rating, s.rating_5based),
              addedAt: toTimestamp(s.last_modified),
              genreText: s.genre || undefined,
              overview: s.plot?.trim() || undefined,
              backdrop: Array.isArray(s.backdrop_path)
                ? s.backdrop_path.find((b) => typeof b === 'string' && b.startsWith('http'))
                : undefined,
              ...((parseYear(s.year) ?? parseYear(s.releaseDate)) && {
                year: parseYear(s.year) ?? parseYear(s.releaseDate),
              }),
            },
          ),
        )),
      ];
}

type CreditLike = Pick<
  TmdbCredit,
  'id' | 'title' | 'original_title' | 'name' | 'original_name' | 'release_date' | 'first_air_date'
> & { media_type?: string };

/** Note Xtream sur 10 (`rating`, sinon `rating_5based` × 2). */
function xtreamRating(rating: unknown, rating5: unknown): number | undefined {
  const r = toNumber(rating as string);
  if (r !== null && r > 0) return Math.min(10, r);
  const r5 = toNumber(rating5 as string);
  return r5 !== null && r5 > 0 ? Math.min(10, r5 * 2) : undefined;
}

/** Horodatage Unix (secondes) ou date ISO -> ms. */
function toTimestamp(value: unknown): number | undefined {
  const n = toNumber(value as string);
  if (n !== null && n > 0) return n < 1e12 ? n * 1000 : n;
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Élément de la playlist correspondant à un crédit TMDB (ID, sinon titre + année ±1). */
export function matchCredit(index: MediaIndex, credit: CreditLike): IndexedMedia | undefined {
  const kind = credit.media_type === 'movie' ? 'vod' : 'series';
  const byId = index.byTmdb.get(`${kind}:${credit.id}`);
  if (byId) return byId;
  const year = parseYear(credit.release_date ?? credit.first_air_date);
  const titles = [credit.title, credit.original_title, credit.name, credit.original_name]
    .filter((t): t is string => !!t)
    .map(normalizeForMatch);
  // Titre normalisé COMPLET identique (tags [FR] / [4K] retirés par cleanMediaTitle), jamais de
  // correspondance partielle ; un titre local portant un autre identifiant TMDB est écarté.
  for (const key of new Set(titles)) {
    if (key.length < 2) continue;
    const candidates = (index.byTitle.get(key) ?? []).filter(
      (c) => c.kind === kind && (!c.tmdbId || c.tmdbId === credit.id),
    );
    const match = candidates.find((c) => !c.year || !year || Math.abs(c.year - year) <= 1);
    if (match) return match;
  }
  return undefined;
}

/** Éléments de la playlist où la personne apparaît d'après le casting local. */
export function findByLocalCast(index: MediaIndex, playlistId: string, personName: string): IndexedMedia[] {
  const key = normalizeForMatch(personName);
  if (!key) return [];
  return index.entries.filter(
    (e) => e.castKeys.includes(key) || localCast.get(`${playlistId}:${e.item.id}`)?.includes(key),
  );
}
