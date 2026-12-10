/**
 * Catalogue unifié : expose les mêmes catégories / éléments que la source soit
 * Xtream Codes ou M3U. Met en cache en mémoire pour la session.
 */
import { fetchAndParseM3U, type M3UParseResult } from './m3uParser';
import { cleanDisplayName, createXtreamClient, xtreamStreamName, type XtreamClient } from './xtreamApi';
import { NetworkError } from './http';
import { playlistSecretStore } from '@/storage/secureStore';
import { getM3UCategoryEntries, getM3UIndex } from '@/store/catalogStore';
import type { CatalogItem, Category, ContentKind, LibraryItem, Playlist } from '@/types/models';

const m3uCache = new Map<string, Promise<M3UParseResult>>();
const xtreamCategoryCache = new Map<string, Promise<Category[]>>();
const itemsCache = new Map<string, Promise<CatalogItem[]>>();

/** Mémorise une promesse et l'oublie si elle échoue (pour pouvoir réessayer). */
function remember<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>) {
  let pending = cache.get(key);
  if (!pending) {
    pending = load();
    cache.set(key, pending);
    pending.catch(() => cache.delete(key));
  }
  return pending;
}

/** Injecte un résultat déjà parsé (ex. juste après l'ajout de la playlist). */
export function primeM3UCache(playlistId: string, result: M3UParseResult) {
  getM3UIndex(result);
  m3uCache.set(playlistId, Promise.resolve(result));
}

export function clearCatalogCache(playlistId: string) {
  m3uCache.delete(playlistId);
  for (const cache of [xtreamCategoryCache, itemsCache] as Map<string, unknown>[]) {
    for (const key of cache.keys()) {
      if (key.startsWith(`${playlistId}:`)) cache.delete(key);
    }
  }
}

export async function getXtreamClient(playlist: Playlist): Promise<XtreamClient> {
  if (playlist.type !== 'xtream') throw new Error('Playlist non Xtream');
  const secret = await playlistSecretStore.get(playlist.id);
  if (secret?.type !== 'xtream') {
    throw new NetworkError('auth', 'Identifiants introuvables pour cette playlist.');
  }
  return createXtreamClient({
    serverUrl: playlist.serverUrl,
    username: secret.username,
    password: secret.password,
  });
}

export function loadM3U(playlist: Playlist): Promise<M3UParseResult> {
  return remember(m3uCache, playlist.id, async () => {
    const secret = await playlistSecretStore.get(playlist.id);
    if (secret?.type !== 'm3u') throw new NetworkError('auth', 'URL M3U introuvable.');
    const result = await fetchAndParseM3U(secret.url);
    // Index par type / catégorie calculé dès le chargement : catégories et zapping en O(1).
    getM3UIndex(result);
    return result;
  });
}

/** Types de contenu disponibles pour la playlist. */
export async function getAvailableKinds(playlist: Playlist): Promise<ContentKind[]> {
  if (playlist.type === 'xtream') return ['live', 'vod', 'series'];
  const { kinds } = getM3UIndex(await loadM3U(playlist));
  return (['live', 'vod', 'series'] as const).filter((k) => kinds.has(k));
}

export async function getCategories(playlist: Playlist, kind: ContentKind): Promise<Category[]> {
  if (playlist.type === 'm3u') {
    // Index précalculé au chargement de la playlist : aucun parcours de toutes les entrées.
    return getM3UIndex(await loadM3U(playlist)).categoriesByKind[kind].map((g) => ({ id: g, name: g, kind }));
  }

  return remember(xtreamCategoryCache, `${playlist.id}:${kind}`, async () => {
    const client = await getXtreamClient(playlist);
    const raw =
      kind === 'live'
        ? await client.getLiveCategories()
        : kind === 'vod'
          ? await client.getVodCategories()
          : await client.getSeriesCategories();
    return raw.map((c) => ({
      id: String(c.category_id),
      name: cleanDisplayName(c.category_name) || `Catégorie ${c.category_id}`,
      kind,
    }));
  });
}

async function loadCategoryItems(playlist: Playlist, category: Category): Promise<CatalogItem[]> {
  if (playlist.type === 'm3u') {
    return getM3UCategoryEntries(await loadM3U(playlist), category.kind, category.id).map((e) => ({
      id: e.id,
      name: e.name,
      kind: e.kind,
      categoryId: e.group,
      logo: e.logo,
      streamUrl: e.url,
      epgId: e.tvgId,
    }));
  }

  const client = await getXtreamClient(playlist);
  const liveFormat = playlist.liveFormat ?? 'ts';
  switch (category.kind) {
    case 'live':
      return (await client.getLiveStreams(category.id)).map((s) => ({
        id: String(s.stream_id),
        name: xtreamStreamName(s, s.stream_id),
        kind: 'live' as const,
        categoryId: category.id,
        logo: s.stream_icon || undefined,
        streamUrl: client.liveStreamUrl(s.stream_id, liveFormat),
        epgId: s.epg_channel_id || undefined,
      }));
    case 'vod':
      return (await client.getVodStreams(category.id)).map((s) => ({
        id: String(s.stream_id),
        name: xtreamStreamName(s, s.stream_id, 'Film'),
        kind: 'vod' as const,
        categoryId: category.id,
        logo: s.stream_icon || undefined,
        extension: s.container_extension || 'mp4',
        streamUrl: client.movieUrl(s.stream_id, s.container_extension || 'mp4'),
      }));
    case 'series':
      return (await client.getSeries(category.id)).map((s) => ({
        id: String(s.series_id),
        name: xtreamStreamName(s, s.series_id, 'Série'),
        kind: 'series' as const,
        categoryId: category.id,
        logo: s.cover || undefined,
      }));
  }
}

/** Éléments d'une catégorie (mis en cache pour la session : zapping instantané). */
export function getCategoryItems(playlist: Playlist, category: Category): Promise<CatalogItem[]> {
  return remember(itemsCache, `${playlist.id}:${category.kind}:${category.id}`, () =>
    loadCategoryItems(playlist, category),
  );
}

/**
 * Reconstruit des éléments lisibles à partir des favoris / de l'historique
 * (les URLs, qui contiennent les identifiants, ne sont jamais stockées en clair).
 */
export async function resolveLibraryItems(
  playlist: Playlist,
  items: LibraryItem[],
): Promise<CatalogItem[]> {
  const own = items.filter((i) => i.playlistId === playlist.id);
  if (own.length === 0) return [];

  if (playlist.type === 'm3u') {
    const { entries } = await loadM3U(playlist);
    return own.flatMap((i) => {
      const e = entries[Number(i.itemId)];
      if (!e || e.kind !== i.kind) return [];
      return [{ id: e.id, name: e.name, kind: e.kind, categoryId: e.group, logo: e.logo, streamUrl: e.url, epgId: e.tvgId }];
    });
  }

  const client = await getXtreamClient(playlist);
  return own.map((i) => ({
    id: i.itemId,
    name: i.name,
    kind: i.kind,
    categoryId: i.categoryId ?? '',
    logo: i.logo,
    epgId: i.epgId,
    extension: i.extension,
    streamUrl:
      i.kind === 'live'
        ? client.liveStreamUrl(i.itemId, playlist.liveFormat ?? 'ts')
        : i.kind === 'vod'
          ? client.movieUrl(i.itemId, i.extension || 'mp4')
          : undefined,
  }));
}

/**
 * URL de lecture d'un film, d'un épisode ou d'une chaîne, sans charger toute
 * la catégorie (ouverture directe depuis une fiche).
 */
export async function resolveStreamUrl(
  playlist: Playlist,
  kind: 'live' | 'vod' | 'episode',
  id: string,
  extension?: string,
): Promise<string> {
  if (playlist.type === 'm3u') {
    const entry = (await loadM3U(playlist)).entries[Number(id)];
    if (!entry) throw new NetworkError('parse', 'Contenu introuvable dans la playlist.');
    return entry.url;
  }
  const client = await getXtreamClient(playlist);
  if (kind === 'live') return client.liveStreamUrl(id, playlist.liveFormat ?? 'ts');
  if (kind === 'episode') return client.episodeUrl(id, extension || 'mp4');
  return client.movieUrl(id, extension || 'mp4');
}
