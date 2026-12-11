import type { AudioTrack, VideoPlayer } from 'expo-video';

/**
 * Compatibilité audio Android : les pistes « cinéma » (Dolby TrueHD, DTS, E-AC3 / DD+)
 * ne sont souvent pas décodables par le matériel (box Android TV, téléphones) :
 * ExoPlayer échoue avec `MediaCodecAudioRenderer … NO_UNSUPPORTED_SUBTYPE`.
 *
 * expo-video n'expose pas le codec des pistes : il est déduit du titre de la piste
 * (`name`, ex. « VFF TrueHD 7.1 Atmos ») ou du message d'erreur du décodeur, qui
 * cite le format fautif (`format=Format(<id>, …, audio/true-hd, …)`).
 */

/** Codecs « cinéma » rarement décodés par le matériel Android. */
const CINEMA_CODEC = /true[\s-]?hd|\bdts\b|dts[\s-]?(hd|x|ma)|e-?ac-?3|\bdd\s?\+|\bddp\b|dolby digital plus|atmos/i;
/** Codecs lus partout (décodeurs logiciels ExoPlayer ou matériels standard). */
const STANDARD_CODEC = /\baac\b|mp4a|(^|[^a-z-])ac-?3\b|\bmp3\b|\bopus\b|\bvorbis\b|st[eé]r[eé]o|\b2\.0\b/i;
const FRENCH = /^(fr|fre|fra)(-|$)/i;
const FRENCH_LABEL = /\b(vf|vff|vfq|vfi|truefrench|french|français)\b/i;

/** Erreur de décodeur audio (codec non supporté par l'appareil). */
const AUDIO_DECODER_ERROR =
  /MediaCodecAudioRenderer|NO_UNSUPPORTED_SUBTYPE|audio\/true-?hd|audio\/eac3|audio\/vnd\.dts|audio\/e-ac-3/i;

const describe = (t: AudioTrack) => `${t.name ?? ''} ${t.label ?? ''}`;

export const isCinemaCodecTrack = (t: AudioTrack) => CINEMA_CODEC.test(describe(t));
export const isStandardCodecTrack = (t: AudioTrack) => STANDARD_CODEC.test(describe(t)) && !isCinemaCodecTrack(t);
const isFrenchTrack = (t: AudioTrack) => FRENCH.test(t.language ?? '') || FRENCH_LABEL.test(describe(t));

export const isAudioDecoderError = (message?: string | null) => !!message && AUDIO_DECODER_ERROR.test(message);

/** Identifiant (`Format(<id>, …)`) de la piste citée par l'erreur du décodeur. */
export function failedTrackId(message?: string | null): string | null {
  const match = message?.match(/Format\(([^,\s)]+)\s*,/);
  return match?.[1] ?? null;
}

export const trackKey = (t: AudioTrack) => t.id ?? `${t.language}|${t.label}|${t.name ?? ''}`;

/** Lecteurs dont la piste audio a été choisie à la main : plus de bascule automatique. */
export const manualAudio = new WeakSet<VideoPlayer>();

/**
 * Meilleure piste lisible, hors pistes déjà en échec (`excluded`) :
 * codec standard en français > codec standard > français non « cinéma » > non « cinéma » > autre.
 */
export function bestCompatibleTrack(
  tracks: readonly AudioTrack[],
  excluded: ReadonlySet<string> = new Set(),
): AudioTrack | undefined {
  const candidates = tracks.filter((t) => !excluded.has(trackKey(t)));
  const score = (t: AudioTrack) =>
    (isStandardCodecTrack(t) ? 4 : 0) + (isCinemaCodecTrack(t) ? 0 : 2) + (isFrenchTrack(t) ? 1 : 0);
  let best: AudioTrack | undefined;
  for (const t of candidates) if (!best || score(t) > score(best)) best = t;
  return best;
}
