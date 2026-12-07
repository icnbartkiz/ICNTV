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
  /** Saut à une position absolue (bornée à la durée). */
  seekTo: (p: VideoPlayer, seconds: number) => {
    const max = p.duration > 0 ? p.duration - 1 : seconds;
    p.currentTime = Math.max(0, Math.min(max, seconds));
  },
  /** Plafond de résolution des flux adaptatifs (HLS / DASH) ; `null` = automatique. */
  setMaxResolution: (p: VideoPlayer, size: VideoSize | null) => {
    p.maxResolution = size;
  },
};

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
