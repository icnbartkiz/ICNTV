import { Platform } from 'react-native';
import type { AudioTrack, SubtitleTrack, VideoPlayer, VideoSize } from 'expo-video';

/**
 * Le lecteur natif se pilote par affectation de propriétés. Ces helpers isolent
 * ces mutations, toujours déclenchées par une action utilisateur (jamais au rendu).
 */
export const playerControls = {
  setAudioTrack: (p: VideoPlayer, track: AudioTrack) => {
    p.audioTrack = track;
  },
  setSubtitleTrack: (p: VideoPlayer, track: SubtitleTrack | null) => {
    p.subtitleTrack = track;
  },
  setVolume: (p: VideoPlayer, volume: number) => {
    p.volume = volume;
  },
  /**
   * Saut à une position absolue, bornée à la durée (celle du flux, sinon la durée
   * catalogue / TMDB en secours). Certains flux IPTV ignorent la première demande
   * pendant leur mise en mémoire tampon : si le lecteur n'a pas rejoint la cible
   * peu après, le saut est relancé une fois en relatif (`seekBy`).
   */
  seekTo: (p: VideoPlayer, seconds: number, knownDuration = 0): number => {
    const duration = effectiveDuration(p, knownDuration);
    const target = Math.max(0, duration > 0 ? Math.min(duration - 1, seconds) : seconds);
    p.currentTime = target;
    // Flux VOD / replay qui ignorent l'affectation : saut relatif immédiat. Android seulement :
    // la lecture de `currentTime` y attend la file principale (saut déjà appliqué), donc pas de
    // double saut ; sur iOS le saut est asynchrone et l'écart serait encore celui d'avant.
    try {
      const now = p.currentTime || 0;
      if (Platform.OS === 'android' && typeof p.seekBy === 'function' && Math.abs(now - target) > 2) p.seekBy(target - now);
    } catch {
      // Lecteur libéré.
    }
    const pending = retryTimers.get(p);
    if (pending) clearTimeout(pending);
    retryTimers.set(
      p,
      setTimeout(() => {
        retryTimers.delete(p);
        try {
          const gap = target - p.currentTime;
          if (Math.abs(gap) > SEEK_RETRY_TOLERANCE_S && p.status === 'readyToPlay') p.seekBy(gap);
        } catch {
          // Lecteur libéré entre-temps (écran fermé).
        }
      }, SEEK_RETRY_DELAY_MS),
    );
    return target;
  },
  /** Plafond de résolution des flux adaptatifs (HLS / DASH) ; `null` = automatique. */
  setMaxResolution: (p: VideoPlayer, size: VideoSize | null) => {
    p.maxResolution = size;
  },
};

const SEEK_RETRY_DELAY_MS = 900;
const SEEK_RETRY_TOLERANCE_S = 4;
const retryTimers = new WeakMap<VideoPlayer, ReturnType<typeof setTimeout>>();

/** Durée utilisable pour le seek : celle du flux, sinon la durée catalogue connue (secondes). */
export function effectiveDuration(p: VideoPlayer, knownDuration = 0): number {
  const d = p.duration;
  if (Number.isFinite(d) && d > 0) return d;
  return knownDuration > 0 ? knownDuration : 0;
}

/** Minutage `HH:MM:SS` (bulle de prévisualisation). */
export function formatTimecode(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** Minutage compact (`1:02:03` ou `12:34`) pour les durées affichées en continu. */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}
