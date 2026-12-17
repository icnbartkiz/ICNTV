/**
 * Recherche globale : chaînes TV, films et séries de toutes les playlists
 * visibles par le profil. Les catégories verrouillées sont exclues (comme sur
 * l'accueil), le contenu des playlists non partagées n'apparaît jamais.
 */
import { languageSignals, type ContentLanguage } from './catalog/languageDetector';
import { getCachedDetails, itemMatchesLanguage, loadDiscoveryCatalog, type DiscoveryCatalog, type DiscoveryItem } from './discovery';
import { resolveRating } from './ratings';
import { getLiveIndex } from './mediaIndex';
import { dedupeMedia, type DedupedMedia } from './mediaDedup';
import type { CatalogItem, Playlist } from '@/types/models';
import { getNormalizedPlot, getNormalizedTitles, prepareQuery, scoreItemByQuery } from '@/store/catalogStore';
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
  /** 📖 Films / séries trouvés par leur synopsis (mots significatifs de la recherche), hors résultats par titre. */
  plot?: DedupedMedia[];
}

/** Score minimal d'un synopsis pour la recherche classique (voir `scoreItemByQuery`). */
const PLOT_MIN_SCORE = 50;
/** Mots significatifs cumulés minimum avant de chercher dans les synopsis (évite « le », « un »…). */
const PLOT_MIN_CHARS = 4;

const positionIndexes = new WeakMap<DiscoveryItem[], Map<DiscoveryItem, number>>();

/** Position de chaque élément du catalogue (une fois par catalogue chargé). */
function positionsOf(items: DiscoveryItem[]): Map<DiscoveryItem, number> {
  let index = positionIndexes.get(items);
  if (!index) {
    index = new Map(items.map((item, i) => [item, i]));
    positionIndexes.set(items, index);
  }
  return index;
}

/** Niveau 2 : synopsis (`normalizedPlot`) contenant les mots significatifs de la phrase. */
function plotSearch(catalog: DiscoveryCatalog, items: DiscoveryItem[], rawQuery: string, exclude: Set<string>, limit: number): DedupedMedia[] {
  const query = prepareQuery([rawQuery]);
  if (query.words.join('').length < PLOT_MIN_CHARS) return [];
  const titles = getNormalizedTitles(catalog.items);
  const positions = positionsOf(catalog.items);
  const hits: { item: DiscoveryItem; score: number }[] = [];
  for (const item of items) {
    if (exclude.has(item.key)) continue;
    const plot = getNormalizedPlot(item, item.overview ?? getCachedDetails(item.key)?.overview);
    if (!plot) continue;
    const score = scoreItemByQuery({ normalizedTitle: titles[positions.get(item) ?? -1] ?? '', normalizedPlot: plot }, query);
    if (score >= PLOT_MIN_SCORE && score < 100) hits.push({ item, score });
  }
  return dedupeMedia(hits.sort((a, b) => b.score - a.score).slice(0, limit * 3).map((h) => h.item)).slice(0, limit);
}

export type SearchType = 'all' | 'movie' | 'series' | 'live';

/** Filtres combinés en ET : un résultat doit les satisfaire TOUS. */
export interface SearchFilters {
  type: SearchType;
  language: ContentLanguage | null;
}

export const NO_SEARCH_FILTERS: SearchFilters = { type: 'all', language: null };

export const hasSearchFilters = (f: SearchFilters) => f.type !== 'all' || f.language !== null;

const mediaAllowed = (item: DiscoveryItem, f: SearchFilters) =>
  (f.type === 'all' || (f.type === 'movie' ? item.kind === 'vod' : f.type === 'series' && item.kind === 'series')) &&
  (!f.language || itemMatchesLanguage(item, f.language));

const channelAllowed = (c: ChannelHit, f: SearchFilters) =>
  (f.type === 'all' || f.type === 'live') && (!f.language || languageSignals(c.item.name, c.categoryName).tags.has(f.language));

/** Garde les éléments (et leurs clés de recherche) qui satisfont le filtre. */
function keep<T>(items: T[], keys: string[], ok: (item: T) => boolean): { items: T[]; keys: string[] } {
  const outItems: T[] = [];
  const outKeys: string[] = [];
  for (let i = 0; i < items.length; i++) {
    if (!ok(items[i])) continue;
    outItems.push(items[i]);
    outKeys.push(keys[i]);
  }
  return { items: outItems, keys: outKeys };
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

/**
 * Recherche texte + filtres (type, langue) en intersection stricte. Sans texte
 * mais avec un filtre actif : parcours du catalogue filtré, mieux notés d'abord.
 */
export function searchAll(
  sources: SearchSources,
  rawQuery: string,
  limit = 40,
  filters: SearchFilters = NO_SEARCH_FILTERS,
): SearchResults {
  const query = normalizeForMatch(rawQuery);
  const filtered = hasSearchFilters(filters);
  if (query.length < 2 && !filtered) return { channels: [], movies: [], series: [] };
  const media = filtered
    ? keep(sources.catalog.items, sources.mediaKeys, (i) => mediaAllowed(i, filters))
    : { items: sources.catalog.items, keys: sources.mediaKeys };
  const channels = filtered
    ? keep(sources.channels, sources.channelKeys, (c) => channelAllowed(c, filters))
    : { items: sources.channels, keys: sources.channelKeys };

  if (query.length < 2) {
    const best = [...media.items]
      .sort((a, b) => (resolveRating(b.key, b.rating) ?? 0) - (resolveRating(a.key, a.rating) ?? 0) || (b.year ?? 0) - (a.year ?? 0))
      .slice(0, limit * 6);
    const deduped = dedupeMedia(best);
    return {
      channels: channels.items.slice(0, limit),
      movies: deduped.filter((m) => m.kind === 'vod').slice(0, limit),
      series: deduped.filter((m) => m.kind === 'series').slice(0, limit),
    };
  }
  // Marge large avant regroupement : plusieurs variantes d'une œuvre comptent pour une.
  const deduped = dedupeMedia(rank(media.items, media.keys, query, limit * 6));
  const byTitle = new Set(deduped.flatMap((m) => [m.key, ...m.alternatives.map((a) => a.key)]));
  return {
    channels: rank(channels.items, channels.keys, query, limit),
    movies: deduped.filter((m) => m.kind === 'vod').slice(0, limit),
    series: deduped.filter((m) => m.kind === 'series').slice(0, limit),
    plot: plotSearch(sources.catalog, media.items, rawQuery, byTitle, limit),
  };
}
