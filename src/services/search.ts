/**
 * Recherche globale : chaînes TV, films et séries de toutes les playlists
 * visibles par le profil. Les catégories verrouillées sont exclues (comme sur
 * l'accueil), le contenu des playlists non partagées n'apparaît jamais.
 */
import { loadDiscoveryCatalog, type DiscoveryCatalog } from './discovery';
import { getLiveIndex } from './mediaIndex';
import { dedupeMedia, type DedupedMedia } from './mediaDedup';
import type { CatalogItem, Playlist } from '@/types/models';
import { normalizeForMatch } from '@/utils/mediaTitle';

export interface ChannelHit {
  key: string;
  playlist: Playlist;
  item: CatalogItem;
  categoryName: string;
}

export interface SearchSources {
  catalog: DiscoveryCatalog;
  channels: ChannelHit[];
  channelKeys: string[];
  mediaKeys: string[];
}

export interface SearchResults {
  channels: ChannelHit[];
  /** Une entrée par œuvre (variantes [FR] / [4K] / autres playlists regroupées). */
  movies: DedupedMedia[];
  series: DedupedMedia[];
}

export async function loadSearchSources(profileId: string): Promise<SearchSources> {
  const catalog = await loadDiscoveryCatalog(profileId);
  const perPlaylist = await Promise.all(
    catalog.playlists.map(async (playlist) => {
      const items = await getLiveIndex(playlist).catch(() => [] as CatalogItem[]);
      return items
        .filter((item) => catalog.isAllowed(playlist.id, 'live', item.categoryId))
        .map((item) => ({
          key: `${playlist.id}:live:${item.id}`,
          playlist,
          item,
          categoryName: catalog.categoryName(playlist.id, 'live', item.categoryId),
        }));
    }),
  );
  const channels = perPlaylist.flat();
  return {
    catalog,
    channels,
    channelKeys: channels.map((c) => normalizeForMatch(c.item.name)),
    mediaKeys: catalog.items.map((i) => normalizeForMatch(i.title)),
  };
}

/** Correspondances : titres commençant par la recherche d'abord. */
function rank<T>(items: T[], keys: string[], query: string, limit: number): T[] {
  const starts: T[] = [];
  const contains: T[] = [];
  for (let i = 0; i < items.length && starts.length < limit; i++) {
    const key = keys[i];
    if (key.startsWith(query)) starts.push(items[i]);
    else if (contains.length < limit && key.includes(query)) contains.push(items[i]);
  }
  return [...starts, ...contains].slice(0, limit);
}

export function searchAll(sources: SearchSources, rawQuery: string, limit = 40): SearchResults {
  const query = normalizeForMatch(rawQuery);
  if (query.length < 2) return { channels: [], movies: [], series: [] };
  // Marge large avant regroupement : plusieurs variantes d'une œuvre comptent pour une.
  const media = dedupeMedia(rank(sources.catalog.items, sources.mediaKeys, query, limit * 6));
  return {
    channels: rank(sources.channels, sources.channelKeys, query, limit),
    movies: media.filter((m) => m.kind === 'vod').slice(0, limit),
    series: media.filter((m) => m.kind === 'series').slice(0, limit),
  };
}
