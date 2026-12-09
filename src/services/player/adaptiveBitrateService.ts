/**
 * Adaptation de la qualité vidéo au débit Internet (anti-coupure).
 *
 * - Mesure du débit RÉEL : lecture en flux (`expo/fetch`) d'un segment HLS du
 *   flux, interrompue après ~1,5 Mo ou 2,5 s. Jamais en parallèle de la lecture
 *   (beaucoup de serveurs IPTV n'autorisent qu'une connexion) et jamais sur un
 *   flux `.ts` continu. Résultat mis en cache 10 min ; à défaut, le type de
 *   réseau (expo-network) donne une estimation prudente.
 * - Classes : Faible < 4 Mb/s, Moyenne 4–12 Mb/s, Rapide > 12 Mb/s.
 * - Plafond initial en mode Auto : 720p (faible), 1080p (moyenne), aucun /
 *   4K (rapide) ; 480p (SD) en mode Économie de données. Seule une mesure
 *   réelle (ou des coupures constatées) plafonne : une simple supposition
 *   « Wi-Fi = moyenne » ne bride plus une TV 4K à 1080p (sauf réseau mobile).
 * - Échelle de repli anti-buffering : 4K → 1080p → 720p → SD.
 */
import { useSyncExternalStore } from 'react';
import { fetch as streamFetch } from 'expo/fetch';
import * as Network from 'expo-network';

import type { VideoQualityPreference } from '@/storage/deviceSettings';

export type ConnectionClass = 'slow' | 'medium' | 'fast';
/** Qualité choisie : Auto (adaptatif) ou plafond fixe. */
export type QualityPreference = VideoQualityPreference;

export const QUALITY_PREFERENCES: QualityPreference[] = ['auto', '2160', '1080', '720', 'sd'];

export const QUALITY_LABELS: Record<QualityPreference, string> = {
  auto: 'Auto (Adaptatif)',
  '2160': '4K / UHD',
  '1080': '1080p FHD',
  '720': '720p HD',
  sd: 'Éco / SD',
};

export const CONNECTION_LABELS: Record<ConnectionClass, string> = {
  slow: 'Faible (< 4 Mb/s)',
  medium: 'Moyenne (4–12 Mb/s)',
  fast: 'Rapide (> 12 Mb/s)',
};

const FIXED_HEIGHT: Record<Exclude<QualityPreference, 'auto'>, number> = { '2160': 2160, '1080': 1080, '720': 720, sd: 480 };

const SLOW_MAX_MBPS = 4;
const MEDIUM_MAX_MBPS = 12;
const ESTIMATE_TTL_MS = 10 * 60_000;
/** Mesure impossible (flux non HLS, serveur lent) : pas de nouvel essai avant 2 min. */
const GUESS_TTL_MS = 2 * 60_000;
const PROBE_MAX_BYTES = 1_500_000;
const PROBE_MAX_MS = 2500;
/** En dessous, la mesure n'est pas significative. */
const PROBE_MIN_BYTES = 96_000;
const PLAYLIST_TIMEOUT_MS = 4000;

export function classifyMbps(mbps: number): ConnectionClass {
  if (mbps < SLOW_MAX_MBPS) return 'slow';
  return mbps <= MEDIUM_MAX_MBPS ? 'medium' : 'fast';
}

/** Libellé court d'une hauteur : 4K, 1080p, 720p, SD. */
export function qualityName(height: number | null | undefined): string {
  if (!height) return 'Auto';
  if (height >= 2000) return '4K';
  if (height >= 1000) return '1080p';
  if (height >= 700) return '720p';
  return 'SD';
}

/**
 * Plafond de résolution (hauteur) à appliquer : `null` = aucun.
 * Auto : selon la classe de connexion ; Économie de données : SD au maximum.
 */
export function capHeightFor(pref: QualityPreference, connection: ConnectionClass | null, dataSaver: boolean): number | null {
  const fixed = pref === 'auto' ? null : FIXED_HEIGHT[pref];
  if (dataSaver) return Math.min(fixed ?? 480, 480);
  if (fixed) return fixed;
  if (connection === 'slow') return 720;
  if (connection === 'medium') return 1080;
  return null;
}

/**
 * Classe de connexion utilisable pour plafonner le mode Auto : mesure réelle
 * ou coupures constatées, ou réseau mobile ; jamais une supposition Wi-Fi.
 */
export function capConnection(e: BandwidthEstimate | null | undefined): ConnectionClass | null {
  if (!e) return null;
  if (e.source === 'measured') return e.connection;
  return e.connection === 'slow' ? 'slow' : null;
}

/** Taille passée à `player.maxResolution` (16:9). */
export const sizeForHeight = (height: number | null) =>
  height ? { width: Math.round((height * 16) / 9), height } : null;

// --- Estimation partagée ---------------------------------------------------------------

export interface BandwidthEstimate {
  mbps: number | null;
  connection: ConnectionClass;
  /** `measured` : segment téléchargé ; `network` : déduit du type de réseau. */
  source: 'measured' | 'network';
  at: number;
}

let estimate: BandwidthEstimate | null = null;
const listeners = new Set<() => void>();

function setEstimate(next: BandwidthEstimate) {
  estimate = next;
  listeners.forEach((l) => l());
}

export const getBandwidthEstimate = () => estimate;

export function useBandwidthEstimate(): BandwidthEstimate | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => estimate,
  );
}

/** Après un repli anti-buffering : la connexion est au moins aussi lente que ce palier. */
export function noteSlowPlayback(cappedHeight: number) {
  const connection: ConnectionClass = cappedHeight <= 720 ? 'slow' : 'medium';
  if (estimate && estimate.connection === connection) return;
  // Coupures réellement constatées : vaut mesure (le plafond Auto est conservé).
  setEstimate({ mbps: estimate?.mbps ?? null, connection, source: 'measured', at: Date.now() });
}

// --- Mesure -------------------------------------------------------------------------------

export const isHlsUrl = (url: string) => /\.m3u8(\?|#|$)/i.test(url);

/** URL relative d'une playlist HLS → absolue (sans `new URL`, incomplet en React Native). */
function resolveUrl(base: string, ref: string): string {
  if (/^https?:\/\//i.test(ref)) return ref;
  const origin = /^(https?:\/\/[^/]+)/i.exec(base)?.[1] ?? '';
  if (ref.startsWith('/')) return `${origin}${ref}`;
  const dir = base.split(/[?#]/)[0].replace(/[^/]*$/, '');
  return `${dir}${ref}`;
}

async function fetchText(url: string, signal?: AbortSignal): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PLAYLIST_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort);
  try {
    const response = await streamFetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** Premier segment d'un flux HLS (variante intermédiaire d'une playlist maître). */
async function firstHlsSegment(url: string, signal?: AbortSignal): Promise<string | null> {
  let playlistUrl = url;
  let text = await fetchText(playlistUrl, signal);
  if (text.includes('#EXT-X-STREAM-INF')) {
    const variants: { bandwidth: number; uri: string }[] = [];
    const lines = text.split(/\r?\n/);
    lines.forEach((line, i) => {
      if (!line.startsWith('#EXT-X-STREAM-INF')) return;
      const uri = lines.slice(i + 1).find((l) => l.trim() && !l.startsWith('#'));
      if (uri) variants.push({ bandwidth: Number(/BANDWIDTH=(\d+)/.exec(line)?.[1] ?? 0), uri: uri.trim() });
    });
    if (variants.length === 0) return null;
    variants.sort((a, b) => a.bandwidth - b.bandwidth);
    playlistUrl = resolveUrl(url, variants[Math.floor(variants.length / 2)].uri);
    text = await fetchText(playlistUrl, signal);
  }
  const segment = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'));
  return segment ? resolveUrl(playlistUrl, segment) : null;
}

/** Télécharge le début d'une ressource finie et renvoie le débit en Mb/s (ou `null`). */
export async function measureThroughput(url: string, signal?: AbortSignal): Promise<number | null> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort);
  const timer = setTimeout(() => controller.abort(), PROBE_MAX_MS + 2000);
  let bytes = 0;
  let started = 0;
  try {
    const response = await streamFetch(url, { signal: controller.signal, headers: { Range: `bytes=0-${PROBE_MAX_BYTES - 1}` } });
    if (!response.ok || !response.body) return null;
    const reader = response.body.getReader();
    started = Date.now();
    while (bytes < PROBE_MAX_BYTES && Date.now() - started < PROBE_MAX_MS) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value?.byteLength ?? 0;
    }
    void reader.cancel().catch(() => undefined);
  } catch {
    // Interrompu (délai, annulation) : on garde ce qui a été reçu.
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    controller.abort();
  }
  const elapsed = (Date.now() - started) / 1000;
  if (!started || bytes < PROBE_MIN_BYTES || elapsed <= 0) return null;
  return (bytes * 8) / elapsed / 1_000_000;
}

/** Estimation prudente selon le type de réseau, quand aucune mesure n'est possible. */
async function networkGuess(): Promise<BandwidthEstimate> {
  const state = await Network.getNetworkStateAsync().catch(() => null);
  const connection: ConnectionClass =
    state?.type === Network.NetworkStateType.ETHERNET
      ? 'fast'
      : state?.type === Network.NetworkStateType.CELLULAR
        ? 'slow'
        : 'medium';
  return { mbps: null, connection, source: 'network', at: Date.now() };
}

let inflight: Promise<BandwidthEstimate> | null = null;

/**
 * Débit estimé pour un flux (mesure si le cache a expiré). À appeler AVANT de
 * lancer la lecture. Ne rejette jamais (sauf annulation).
 */
export async function ensureBandwidthEstimate(streamUrl: string, signal?: AbortSignal): Promise<BandwidthEstimate> {
  if (estimate && Date.now() - estimate.at < (estimate.source === 'measured' ? ESTIMATE_TTL_MS : GUESS_TTL_MS)) {
    return estimate;
  }
  inflight ??= (async () => {
    try {
      // Seuls les segments HLS sont des ressources finies, mesurables sans risque.
      const segment = isHlsUrl(streamUrl) ? await firstHlsSegment(streamUrl, signal).catch(() => null) : null;
      const mbps = segment ? await measureThroughput(segment, signal) : null;
      const next: BandwidthEstimate =
        mbps !== null ? { mbps, connection: classifyMbps(mbps), source: 'measured', at: Date.now() } : await networkGuess();
      // Une mesure réelle récente n'est pas remplacée par une simple supposition.
      if (next.source === 'measured' || !estimate || estimate.source !== 'measured') setEstimate(next);
      return estimate ?? next;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** « 8,4 Mb/s · Moyenne » ou « Moyenne (estimée) ». */
export function describeEstimate(e: BandwidthEstimate | null): string {
  if (!e) return 'débit non mesuré';
  const speed = e.mbps !== null ? `${e.mbps.toFixed(1).replace('.', ',')} Mb/s · ` : '';
  return `${speed}${CONNECTION_LABELS[e.connection]}${e.source === 'network' ? ' (estimée)' : ''}`;
}
