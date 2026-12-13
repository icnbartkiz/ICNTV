/**
 * Service EPG unifié.
 *
 * Sources, par ordre de priorité :
 *  - Guide XMLTV (URL personnalisée d'une playlist M3U, ou xmltv.php si activé
 *    sur une playlist Xtream) : chargé une fois, mis en cache mémoire + disque (12 h).
 *  - API Xtream par chaîne : get_short_epg (listes) et get_simple_data_table
 *    (grille détaillée), mis en cache mémoire 15 min, requêtes limitées en parallèle.
 */
import { deleteCachedGuide, readCachedGuide, writeCachedGuide } from './epgCache';
import { fetchAndParseXmltv, normalizeChannelName, type XmltvGuide } from './xmltvParser';
import { getXtreamClient, loadM3U } from '../catalog';
import type { CatalogItem, EpgProgramme, Playlist } from '@/types/models';
import { whenSecondaryAllowed } from '@/services/playbackPriority';

const XTREAM_TTL_MS = 15 * 60_000;
const MAX_CONCURRENT_REQUESTS = 4;

// --- Sélection de la source ----------------------------------------------------

export type EpgSource = { type: 'xmltv'; url: string } | { type: 'xtream-api' } | { type: 'none' };

export async function getEpgSource(playlist: Playlist): Promise<EpgSource> {
  if (playlist.type === 'm3u') {
    return playlist.epgUrl ? { type: 'xmltv', url: playlist.epgUrl } : { type: 'none' };
  }
  if (playlist.useXmltv) {
    const client = await getXtreamClient(playlist);
    return { type: 'xmltv', url: client.xmltvUrl() };
  }
  return { type: 'xtream-api' };
}

// --- Guide XMLTV --------------------------------------------------------------

const guides = new Map<string, Promise<XmltvGuide>>();

export interface GuideLoadOptions {
  forceRefresh?: boolean;
  onProgress?: (programmeCount: number) => void;
}

/** Chaînes de la playlist M3U, pour ne garder que leurs programmes. */
async function wantedChannels(playlist: Playlist) {
  if (playlist.type !== 'm3u') return {};
  const { entries } = await loadM3U(playlist);
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const e of entries) {
    if (e.kind !== 'live') continue;
    if (e.tvgId) ids.add(e.tvgId);
    names.add(normalizeChannelName(e.tvgName || e.name));
  }
  return { wantedChannelIds: ids, wantedChannelNames: names };
}

export function loadXmltvGuide(
  playlist: Playlist,
  url: string,
  options: GuideLoadOptions = {},
): Promise<XmltvGuide> {
  if (options.forceRefresh) {
    guides.delete(playlist.id);
    deleteCachedGuide(playlist.id);
  }
  let pending = guides.get(playlist.id);
  if (!pending) {
    pending = (async () => {
      const cached = await readCachedGuide(playlist.id, url);
      if (cached) return cached.guide;
      await whenSecondaryAllowed();
      const guide = await fetchAndParseXmltv(url, {
        ...(await wantedChannels(playlist)),
        onProgress: options.onProgress,
      });
      await writeCachedGuide(playlist.id, url, guide, Date.now());
      return guide;
    })();
    guides.set(playlist.id, pending);
    pending.catch(() => guides.delete(playlist.id));
  }
  return pending;
}

export function clearEpgCache(playlistId: string) {
  guides.delete(playlistId);
  deleteCachedGuide(playlistId);
  for (const key of xtreamCache.keys()) {
    if (key.startsWith(`${playlistId}:`)) xtreamCache.delete(key);
  }
  for (const key of xtreamResolved.keys()) {
    if (key.startsWith(`${playlistId}:`)) xtreamResolved.delete(key);
  }
}

function lookupGuide(guide: XmltvGuide, item: CatalogItem): EpgProgramme[] {
  if (item.epgId) {
    const byId = guide.programmes.get(item.epgId);
    if (byId) return byId;
  }
  const idFromName = guide.channelIdsByName.get(normalizeChannelName(item.name));
  return (idFromName && guide.programmes.get(idFromName)) || [];
}

// --- API Xtream par chaîne ----------------------------------------------------

const xtreamCache = new Map<string, { at: number; promise: Promise<EpgProgramme[]> }>();
/** Réponses Xtream déjà reçues (lecture synchrone pour la recherche). */
const xtreamResolved = new Map<string, { at: number; list: EpgProgramme[] }>();
let running = 0;
const queue: (() => void)[] = [];

/** Limite le nombre de requêtes EPG simultanées (listes de centaines de chaînes). */
async function withConcurrencyLimit<T>(task: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT_REQUESTS) {
    await new Promise<void>((resolve) => queue.push(resolve));
  }
  running++;
  try {
    // Démarrage d'une vidéo : le guide attend la fin de la fenêtre de priorité.
    await whenSecondaryAllowed();
    return await task();
  } finally {
    running--;
    queue.shift()?.();
  }
}

function cachedXtream(key: string, load: () => Promise<EpgProgramme[]>) {
  const hit = xtreamCache.get(key);
  if (hit && Date.now() - hit.at < XTREAM_TTL_MS) return hit.promise;
  const promise = withConcurrencyLimit(load);
  xtreamCache.set(key, { at: Date.now(), promise });
  promise.then((list) => xtreamResolved.set(key, { at: Date.now(), list })).catch(() => undefined);
  promise.catch(() => xtreamCache.delete(key));
  return promise;
}

// --- API publique --------------------------------------------------------------

/** Programmes non terminés, triés. */
const upcoming = (list: EpgProgramme[], now: number) => list.filter((p) => p.end > now);

/** Programme en cours + quelques suivants (léger : pour les listes de chaînes). */
export async function getNowNext(
  playlist: Playlist,
  item: CatalogItem,
  count = 3,
): Promise<EpgProgramme[]> {
  if (item.kind !== 'live') return [];
  const source = await getEpgSource(playlist);
  const now = Date.now();
  if (source.type === 'xmltv') {
    return upcoming(lookupGuide(await loadXmltvGuide(playlist, source.url), item), now).slice(0, count);
  }
  if (source.type === 'xtream-api') {
    const list = await cachedXtream(`${playlist.id}:short:${item.id}`, async () =>
      (await getXtreamClient(playlist)).getShortEpg(item.id, 4),
    );
    return upcoming(list, now).slice(0, count);
  }
  return [];
}

/** Grille détaillée de la chaîne (programme en cours + à venir). */
export async function getSchedule(playlist: Playlist, item: CatalogItem): Promise<EpgProgramme[]> {
  if (item.kind !== 'live') return [];
  const source = await getEpgSource(playlist);
  const now = Date.now();
  if (source.type === 'xmltv') {
    return upcoming(lookupGuide(await loadXmltvGuide(playlist, source.url), item), now);
  }
  if (source.type === 'xtream-api') {
    const list = await cachedXtream(`${playlist.id}:full:${item.id}`, async () => {
      const client = await getXtreamClient(playlist);
      const full = await client.getSimpleDataTable(item.id);
      // Certains serveurs ne remplissent pas la grille complète : repli sur l'EPG court.
      return full.length > 0 ? full : client.getShortEpg(item.id, 20);
    });
    return upcoming(list, now);
  }
  return [];
}

/** Programme en cours à l'instant `now` dans une liste triée. */
export function findCurrent(list: EpgProgramme[], now: number): EpgProgramme | undefined {
  return list.find((p) => p.start <= now && p.end > now);
}

/**
 * Grilles connues localement pour un lot de chaînes d'une playlist, sans
 * requête par chaîne : guide XMLTV (cache mémoire / disque, téléchargé au
 * besoin) ou, pour l'API Xtream, les réponses déjà reçues pendant la session.
 * Sert à la recherche par programme (« En ce moment : … »).
 */
export async function getKnownSchedules(
  playlist: Playlist,
  items: CatalogItem[],
): Promise<Map<string, EpgProgramme[]>> {
  const out = new Map<string, EpgProgramme[]>();
  const now = Date.now();
  const source = await getEpgSource(playlist);
  if (source.type === 'xmltv') {
    const guide = await loadXmltvGuide(playlist, source.url);
    for (const item of items) {
      if (item.kind !== 'live') continue;
      const list = lookupGuide(guide, item);
      if (list.length > 0) out.set(item.id, list);
    }
  } else if (source.type === 'xtream-api') {
    for (const item of items) {
      for (const kind of ['short', 'full']) {
        const hit = xtreamResolved.get(`${playlist.id}:${kind}:${item.id}`);
        if (hit && now - hit.at < XTREAM_TTL_MS && hit.list.length > 0) {
          out.set(item.id, hit.list);
          break;
        }
      }
    }
  }
  return out;
}
