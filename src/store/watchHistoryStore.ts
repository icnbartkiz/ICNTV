/**
 * « Reprendre la lecture » et historique récent : actions de retrait.
 *
 * - `removeFromWatchHistory` : l'entrée (et, pour une série, ses autres épisodes
 *   en cours) est remise à zéro localement (AsyncStorage) ; la pierre tombale
 *   part dans Supabase `watch_history` (via `onProgressSaved` → `syncEngine`),
 *   donc l'élément ne réapparaît pas à la synchronisation suivante.
 * - `removeFromRecentHistory` : retire une chaîne / un titre de l'historique
 *   récent (entités `h:` de `households.profiles`, suppression propagée par la
 *   fusion 3 voies).
 */
import { removeFromUserHistory } from '@/storage/libraryRepository';
import { dismissProgress, getProgressMap, parseProgressKey } from '@/storage/progressRepository';

/** Retire de « Reprendre la lecture » (clé de progression `${playlistId}:vod|episode:${id}`). Renvoie les clés retirées. */
export async function removeFromWatchHistory(profileId: string, key: string): Promise<string[]> {
  const map = await getProgressMap(profileId);
  const entry = map[key];
  const parsed = parseProgressKey(key);
  const seriesId = entry?.meta?.seriesId;
  // Série : une seule carte affichée, mais tous ses épisodes en cours doivent partir.
  const keys =
    parsed && seriesId
      ? Object.entries(map)
          .filter(([k, p]) => p.meta?.seriesId === seriesId && parseProgressKey(k)?.playlistId === parsed.playlistId)
          .map(([k]) => k)
      : [key];
  return dismissProgress(profileId, keys);
}

/** Retire de l'historique récent (clé `${playlistId}:${kind}:${itemId}`). */
export function removeFromRecentHistory(profileId: string, key: string): Promise<void> {
  return removeFromUserHistory(profileId, key);
}
