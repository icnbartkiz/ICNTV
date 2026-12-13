/**
 * Cache disque du catalogue (dossier cache privé de l'app) : playlist M3U
 * parsée, listes Xtream de films / séries / chaînes. Au démarrage, le
 * catalogue est relu depuis le disque au lieu d'être retéléchargé et reparsé.
 *
 * Stratégie « stale-while-revalidate » :
 * - cache récent (< `FRESH_MS`) : utilisé tel quel, aucune requête ;
 * - cache ancien (< `MAX_AGE_MS`) : utilisé immédiatement, rafraîchi en
 *   arrière-plan (après la fenêtre de priorité vidéo) pour le prochain lancement ;
 * - pas de cache (ou trop vieux / format changé) : chargement réseau puis écriture.
 */
import { Directory, File, Paths } from 'expo-file-system';

import { whenSecondaryAllowed } from '@/services/playbackPriority';
import { hashString } from '@/services/epg/epgCache';

const FORMAT_VERSION = 1;
export const FRESH_MS = 12 * 3_600_000;
const MAX_AGE_MS = 7 * 24 * 3_600_000;
const DIR = 'catalog';

interface CachedPayload<S> {
  v: number;
  /** Empreinte de la source (l'URL elle-même peut contenir des identifiants). */
  source: string;
  fetchedAt: number;
  data: S;
}

const cacheDir = () => new Directory(Paths.cache, DIR);
const cacheFile = (playlistId: string, name: string) => new File(Paths.cache, DIR, `${playlistId}-${name}.json`);

async function readCache<S>(playlistId: string, name: string, source: string): Promise<CachedPayload<S> | null> {
  try {
    const file = cacheFile(playlistId, name);
    if (!file.exists) return null;
    const payload = JSON.parse(await file.text()) as CachedPayload<S>;
    if (payload.v !== FORMAT_VERSION || payload.source !== source) return null;
    if (Date.now() - payload.fetchedAt > MAX_AGE_MS) return null;
    return payload;
  } catch (error) {
    console.warn('[catalog] cache illisible, il sera reconstruit', error);
    return null;
  }
}

async function writeCache<S>(playlistId: string, name: string, source: string, data: S): Promise<void> {
  try {
    const dir = cacheDir();
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    const file = cacheFile(playlistId, name);
    if (!file.exists) file.create({ intermediates: true });
    const payload: CachedPayload<S> = { v: FORMAT_VERSION, source: hashString(source), fetchedAt: Date.now(), data };
    await file.write(JSON.stringify(payload));
  } catch (error) {
    console.warn('[catalog] écriture du cache impossible', error);
  }
}

/** Supprime le cache disque d'une playlist (modifiée, rafraîchie, supprimée). */
export function deleteCatalogDiskCache(playlistId: string): void {
  try {
    const dir = cacheDir();
    if (!dir.exists) return;
    for (const entry of dir.list()) {
      if (entry instanceof File && entry.name.startsWith(`${playlistId}-`)) entry.delete();
    }
  } catch {
    // sans importance
  }
}

/** Écrit directement une valeur déjà chargée (ex. playlist parsée à l'ajout). */
export async function primeDiskCache<T, S = T>({
  playlistId,
  name,
  source,
  value,
  serialize = (v) => v as unknown as S,
}: {
  playlistId: string;
  name: string;
  source: string;
  value: T;
  serialize?: (value: T) => S | Promise<S>;
}): Promise<void> {
  await whenSecondaryAllowed();
  await writeCache(playlistId, name, source, await serialize(value)).catch(() => undefined);
}

/** Rafraîchissements en arrière-plan en cours (un seul par cache). */
const refreshing = new Set<string>();

export interface DiskCacheOptions<T, S> {
  playlistId: string;
  /** Nom du jeu de données (`m3u`, `media`, `live`). */
  name: string;
  /** Identité de la source (URL, compte…) : un changement invalide le cache. */
  source: string;
  load: () => Promise<T>;
  /** Forme compacte écrite sur le disque (défaut : la valeur elle-même). */
  serialize?: (value: T) => S | Promise<S>;
  deserialize?: (data: S) => T | Promise<T>;
  /** Valeur à ne pas écrire (ex. liste vide après une erreur réseau). */
  shouldCache?: (value: T) => boolean;
}

/** Données du catalogue depuis le disque si possible, sinon le réseau (voir en-tête). */
export async function withDiskCache<T, S = T>({
  playlistId,
  name,
  source,
  load,
  serialize = (v) => v as unknown as S,
  deserialize = (d) => d as unknown as T,
  shouldCache = () => true,
}: DiskCacheOptions<T, S>): Promise<T> {
  const sourceHash = hashString(source);
  const cached = await readCache<S>(playlistId, name, sourceHash);
  if (cached) {
    try {
      const value = await deserialize(cached.data);
      const key = `${playlistId}-${name}`;
      if (Date.now() - cached.fetchedAt > FRESH_MS && !refreshing.has(key)) {
        refreshing.add(key);
        void (async () => {
          await whenSecondaryAllowed();
          const fresh = await load();
          if (shouldCache(fresh)) await writeCache(playlistId, name, source, await serialize(fresh));
        })()
          .catch(() => undefined)
          .finally(() => refreshing.delete(key));
      }
      return value;
    } catch {
      // Cache corrompu : rechargement réseau.
    }
  }
  const value = await load();
  if (!shouldCache(value)) return value;
  // Écriture différée : ne retarde pas l'affichage du catalogue.
  void (async () => {
    await whenSecondaryAllowed();
    await writeCache(playlistId, name, source, await serialize(value));
  })().catch(() => undefined);
  return value;
}
