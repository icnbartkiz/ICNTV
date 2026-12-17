/**
 * Positions de lecture par profil (reprise des films et épisodes, badge « Vu »).
 */
import { storageKeys } from './keys';
import { readJson, updateJson } from './jsonStore';

export type ProgressKind = 'vod' | 'episode';

/** De quoi relancer la lecture depuis l'accueil (« Reprendre la lecture »). */
export interface ProgressMeta {
  title: string;
  logo?: string;
  categoryId: string;
  categoryName?: string;
  extension?: string;
  /** Épisode : série parente. */
  seriesId?: string;
  seriesTitle?: string;
  /** Épisode : numéros de saison / d'épisode (clé de synchronisation multi-appareils). */
  season?: number;
  episode?: number;
  /** Identifiant TMDB du film ou de la série, s'il est connu. */
  tmdbId?: number;
}

export interface PlaybackProgress {
  /** Secondes. */
  position: number;
  duration: number;
  finished: boolean;
  updatedAt: number;
  meta?: ProgressMeta;
}

/** Décompose une clé `${playlistId}:${kind}:${id}`. */
export function parseProgressKey(key: string): { playlistId: string; kind: ProgressKind; id: string } | null {
  const m = /^(.+):(vod|episode):(.+)$/.exec(key);
  return m ? { playlistId: m[1], kind: m[2] as ProgressKind, id: m[3] } : null;
}

export type ProgressMap = Record<string, PlaybackProgress>;

// --- Notification (synchronisation multi-appareils) ---------------------------------

type ProgressListener = (profileId: string, key: string, progress: PlaybackProgress) => void;
const listeners = new Set<ProgressListener>();

/** Appelé après chaque position enregistrée localement. */
export function onProgressSaved(listener: ProgressListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const MAX_ENTRIES = 1000;
/** Au-delà de 92 % (générique de fin), le contenu est considéré comme vu. */
const FINISHED_RATIO = 0.92;
/** Pas de reprise pour les 30 premières secondes. */
const MIN_RESUME_S = 30;

export const progressKey = (playlistId: string, kind: ProgressKind, id: string) =>
  `${playlistId}:${kind}:${id}`;

export function getProgressMap(profileId: string): Promise<ProgressMap> {
  return readJson<ProgressMap>(storageKeys.progress(profileId), {});
}

export async function getProgress(profileId: string, key: string): Promise<PlaybackProgress | null> {
  return (await getProgressMap(profileId))[key] ?? null;
}

export async function saveProgress(
  profileId: string,
  key: string,
  position: number,
  duration: number,
  meta?: ProgressMeta,
): Promise<void> {
  if (!Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0) return;
  const finished = position / duration >= FINISHED_RATIO;
  const saved = await updateJson<ProgressMap>(storageKeys.progress(profileId), {}, (map) => {
    const next: ProgressMap = {
      ...map,
      [key]: {
        position,
        duration,
        finished: finished || !!map[key]?.finished,
        updatedAt: Date.now(),
        meta: meta ?? map[key]?.meta,
      },
    };
    const keys = Object.keys(next);
    if (keys.length > MAX_ENTRIES) {
      keys
        .sort((a, b) => next[a].updatedAt - next[b].updatedAt)
        .slice(0, keys.length - MAX_ENTRIES)
        .forEach((k) => delete next[k]);
    }
    return next;
  });
  const entry = saved[key];
  if (entry) listeners.forEach((l) => l(profileId, key, entry));
}

/** Proportion à partir de laquelle une entrée figure dans « Reprendre la lecture ». */
const CONTINUE_MIN_RATIO = 0.02;

/**
 * « Retirer de Reprendre la lecture » : chaque entrée EN COURS est remise à zéro
 * (position 0, date de mise à jour = maintenant) au lieu d'être effacée. Cette
 * pierre tombale part dans `watch_history` (synchronisation) et, plus récente
 * que les lignes des autres appareils, empêche l'élément de réapparaître à la
 * synchronisation suivante, ici comme ailleurs. Les épisodes déjà vus gardent
 * leur badge « Vu ». Renvoie les clés modifiées.
 */
export async function dismissProgress(profileId: string, keys: readonly string[]): Promise<string[]> {
  const now = Date.now();
  const changed: string[] = [];
  const saved = await updateJson<ProgressMap>(storageKeys.progress(profileId), {}, (map) => {
    const next = { ...map };
    for (const key of keys) {
      const entry = next[key];
      if (!entry || entry.finished || entry.duration <= 0 || entry.position / entry.duration < CONTINUE_MIN_RATIO) continue;
      next[key] = { ...entry, position: 0, updatedAt: now };
      changed.push(key);
    }
    return changed.length ? next : map;
  });
  for (const key of changed) {
    const entry = saved[key];
    if (entry) listeners.forEach((l) => l(profileId, key, entry));
  }
  return changed;
}

/**
 * Fusion d'entrées venues d'un autre appareil : l'entrée la plus récente
 * (`updatedAt`) gagne. Sans notification (pas de renvoi vers le cloud).
 */
export async function mergeProgress(profileId: string, incoming: ProgressMap): Promise<number> {
  let changed = 0;
  const keys = Object.keys(incoming);
  if (keys.length === 0) return 0;
  await updateJson<ProgressMap>(storageKeys.progress(profileId), {}, (map) => {
    const next = { ...map };
    for (const k of keys) {
      const remote = incoming[k];
      const local = next[k];
      if (!local || remote.updatedAt > local.updatedAt) {
        next[k] = { ...remote, meta: remote.meta ?? local?.meta };
        changed++;
      }
    }
    return changed > 0 ? next : map;
  });
  return changed;
}

/** Position de reprise, ou 0 si le contenu est terminé / à peine commencé. */
export function resumePosition(progress: PlaybackProgress | null | undefined): number {
  if (!progress) return 0;
  const ratio = progress.position / progress.duration;
  if (progress.position < MIN_RESUME_S || ratio >= FINISHED_RATIO) return 0;
  return progress.position;
}

/** Proportion vue (0-1) pour les barres de progression. */
export function progressRatio(progress: PlaybackProgress | null | undefined): number {
  if (!progress || progress.duration <= 0) return 0;
  return progress.finished ? 1 : Math.min(1, progress.position / progress.duration);
}
