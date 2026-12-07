/**
 * Retrouve dans les playlists de CET appareil le film ou l'épisode d'une ligne
 * `watch_history` venue d'un autre appareil (la table ne stocke pas de clé
 * locale) : par identifiant TMDB, sinon par titre normalisé, puis saison /
 * épisode pour les séries. Sert à alimenter « Reprendre la lecture ».
 */
import { getDetails, loadDiscoveryCatalog, type DiscoveryCatalog, type DiscoveryItem } from '../discovery';
import type { WatchHistoryRow } from './supabaseSyncService';
import { progressKey, type ProgressMeta } from '@/storage/progressRepository';
import { normalizeForMatch } from '@/utils/mediaTitle';

export interface ResolvedMedia {
  key: string;
  meta: ProgressMeta;
}

interface ParsedMediaKey {
  kind: 'movie' | 'series';
  tmdbId?: number;
  /** Titre normalisé (`normalizeForMatch`). */
  title?: string;
  season?: number;
  episode?: number;
  /** Clé locale de repli (`local:<playlistId>:<kind>:<id>`). */
  localKey?: string;
}

/** Inverse de `mediaKeyFor` : tmdb:movie:603, tmdb:tv:1399:s01e02, title:matrix:movie, title:dark:series:s01e02. */
export function parseMediaKey(mediaKey: string): ParsedMediaKey | null {
  if (mediaKey.startsWith('local:')) {
    const localKey = mediaKey.slice(6);
    return { kind: /:episode:/.test(localKey) ? 'series' : 'movie', localKey };
  }
  const ep = /:s(\d+)e(\d+)$/.exec(mediaKey);
  const episode = ep ? { season: Number(ep[1]), episode: Number(ep[2]) } : {};
  let m = /^tmdb:movie:(\d+)$/.exec(mediaKey);
  if (m) return { kind: 'movie', tmdbId: Number(m[1]) };
  m = /^tmdb:tv:(\d+):s\d+e\d+$/.exec(mediaKey);
  if (m) return { kind: 'series', tmdbId: Number(m[1]), ...episode };
  m = /^title:(.+):movie$/.exec(mediaKey);
  if (m) return { kind: 'movie', title: m[1].replace(/_/g, '') };
  m = /^title:(.+):series:s\d+e\d+$/.exec(mediaKey);
  if (m) return { kind: 'series', title: m[1].replace(/_/g, ''), ...episode };
  return null;
}

function findItem(catalog: DiscoveryCatalog, kind: 'vod' | 'series', parsed: ParsedMediaKey): DiscoveryItem | undefined {
  const candidates = catalog.items.filter((i) => i.kind === kind);
  if (parsed.tmdbId) {
    const byTmdb = candidates.find((i) => i.tmdbId === parsed.tmdbId);
    if (byTmdb) return byTmdb;
  }
  if (parsed.title) return candidates.find((i) => normalizeForMatch(i.title) === parsed.title);
  return undefined;
}

/**
 * Résout des lignes (déjà filtrées : aucune entrée locale ne leur correspond).
 * Les épisodes demandent la fiche de la série (réseau) : nombre limité par appel.
 */
export async function resolveRemoteRows(
  profileId: string,
  rows: WatchHistoryRow[],
  maxSeriesLookups = 15,
): Promise<Map<WatchHistoryRow, ResolvedMedia>> {
  const out = new Map<WatchHistoryRow, ResolvedMedia>();
  if (rows.length === 0) return out;
  let catalog: DiscoveryCatalog | null = null;
  let seriesLookups = 0;
  for (const row of rows) {
    const parsed = parseMediaKey(row.media_key);
    if (!parsed) continue;
    const poster = row.poster_url ?? undefined;
    const title = row.title ?? '';
    if (parsed.localKey) {
      const ep = /^(.+):(vod|episode):(.+)$/.exec(parsed.localKey);
      if (ep) out.set(row, { key: parsed.localKey, meta: { title, logo: poster, categoryId: '' } });
      continue;
    }
    catalog ??= await loadDiscoveryCatalog(profileId);
    if (parsed.kind === 'movie') {
      const item = findItem(catalog, 'vod', parsed);
      if (!item) continue;
      out.set(row, {
        key: progressKey(item.playlist.id, 'vod', item.item.id),
        meta: {
          title: title || item.title,
          logo: poster ?? item.poster,
          categoryId: item.item.categoryId,
          categoryName: item.categoryName,
          extension: item.item.extension,
          tmdbId: parsed.tmdbId ?? item.tmdbId,
        },
      });
      continue;
    }
    const season = row.season_number ?? parsed.season;
    const number = row.episode_number ?? parsed.episode;
    if (season == null || number == null || seriesLookups >= maxSeriesLookups) continue;
    const series = findItem(catalog, 'series', parsed);
    if (!series) continue;
    seriesLookups++;
    const details = await getDetails(series).catch(() => null);
    const episode =
      details && 'seasons' in details
        ? details.seasons.flatMap((s) => s.episodes).find((e) => e.season === season && e.number === number)
        : undefined;
    if (!episode) continue;
    out.set(row, {
      key: progressKey(series.playlist.id, 'episode', episode.id),
      meta: {
        title: title || `${details?.title ?? series.title} · S${season} E${number} · ${episode.title}`,
        logo: poster ?? details?.poster ?? series.poster,
        categoryId: series.item.categoryId,
        categoryName: series.categoryName,
        extension: episode.extension,
        seriesId: series.item.id,
        seriesTitle: details?.title ?? series.title,
        season,
        episode: number,
        tmdbId: parsed.tmdbId ?? details?.tmdbId ?? series.tmdbId,
      },
    });
  }
  return out;
}
