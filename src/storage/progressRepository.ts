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
  await updateJson<ProgressMap>(storageKeys.progress(profileId), {}, (map) => {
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
