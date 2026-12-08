/**
 * Google Cast natif (Chromecast, Google TV, Android TV avec Chromecast intégré)
 * via `react-native-google-cast`, sans la boîte de dialogue système : la liste
 * des appareils et le pilotage sont affichés dans ICNTV.
 *
 * Toutes les fonctions sont protégées : sur Android TV, dans Expo Go, ou sur
 * un téléphone sans services Google Play, le module natif est absent ou
 * inutilisable et Google Cast est simplement indisponible (aucun plantage).
 */
import { NativeModules, Platform } from 'react-native';
import GoogleCast, {
  MediaHlsSegmentFormat,
  MediaHlsVideoSegmentFormat,
  MediaPlayerIdleReason,
  MediaPlayerState,
  MediaStreamType,
  PlayServicesState,
  type CastSession,
  type Device,
  type MediaInfo,
} from 'react-native-google-cast';

import type { CastController } from './castSession';
import { applyLiveFormat } from '../playback';

export interface NativeCastDevice {
  id: string;
  name: string;
  model: string;
}

export interface CastMedia {
  url: string;
  title: string;
  posterUrl?: string;
  /** Position de départ (secondes). */
  startTime: number;
  isLive: boolean;
  /** Épisode : titre de la série. */
  seriesTitle?: string;
  durationSeconds?: number;
}

const SESSION_TIMEOUT_MS = 20_000;

/** Module natif présent (build EAS) et pas sur une TV. */
const nativePresent = () => Platform.OS !== 'web' && !Platform.isTV && !!NativeModules.RNGCCastContext;

let availability: Promise<boolean> | null = null;

/** Google Cast utilisable sur ce téléphone (module natif + services Google Play à jour). */
export function isGoogleCastAvailable(): Promise<boolean> {
  availability ??= (async () => {
    if (!nativePresent()) return false;
    try {
      const state = await GoogleCast.getPlayServicesState();
      // iOS : pas de services Google Play, `null`.
      return state === null ? Platform.OS === 'ios' : state === PlayServicesState.SUCCESS;
    } catch {
      return false;
    }
  })();
  return availability;
}

function toDevice(d: Device): NativeCastDevice | null {
  // Enceintes audio seules exclues ; capacités absentes = appareil conservé.
  if (d.capabilities?.length && !d.capabilities.includes('VideoOut')) return null;
  return { id: d.deviceId, name: d.friendlyName || d.modelName || 'Chromecast', model: d.modelName ?? '' };
}

/** Suit les appareils Google Cast du Wi-Fi ; renvoie la fonction d'arrêt. */
export function watchGoogleCastDevices(onDevices: (devices: NativeCastDevice[]) => void): () => void {
  let stopped = false;
  let subscription: { remove: () => void } | null = null;
  const emit = (devices: Device[]) => {
    if (!stopped) onDevices(devices.map(toDevice).filter((d): d is NativeCastDevice => d !== null));
  };
  void isGoogleCastAvailable().then((ok) => {
    if (!ok || stopped) return;
    try {
      const discovery = GoogleCast.getDiscoveryManager();
      void discovery.startDiscovery().catch(() => undefined);
      void discovery.getDevices().then(emit, () => undefined);
      subscription = discovery.onDevicesUpdated(emit);
    } catch {
      // Module natif inutilisable : aucun appareil Google Cast.
    }
  });
  return () => {
    stopped = true;
    subscription?.remove();
  };
}

/**
 * URL envoyée au Chromecast : le récepteur lit le HLS mais pas le MPEG-TS brut,
 * le direct `.ts` est donc converti en `.m3u8` (Xtream, ou extension `.ts`).
 */
export function chromecastUrl(url: string, isLive: boolean): string {
  if (!isLive) return url;
  const xtream = applyLiveFormat(url, 'm3u8');
  if (xtream !== url) return xtream;
  return url.replace(/\.ts(?=($|\?))/i, '.m3u8');
}

function contentTypeOf(url: string): string {
  const path = url.split('?')[0].toLowerCase();
  if (path.endsWith('.m3u8')) return 'application/x-mpegURL';
  if (path.endsWith('.mkv')) return 'video/x-matroska';
  if (path.endsWith('.webm')) return 'video/webm';
  if (path.endsWith('.ts')) return 'video/mp2t';
  return 'video/mp4';
}

function buildMediaInfo(media: CastMedia): MediaInfo {
  const url = chromecastUrl(media.url, media.isLive);
  const contentType = contentTypeOf(url);
  const images = media.posterUrl && /^https?:\/\//i.test(media.posterUrl) ? [{ url: media.posterUrl }] : [];
  const hls = contentType === 'application/x-mpegURL';
  return {
    contentUrl: url,
    contentId: url,
    contentType,
    streamType: media.isLive ? MediaStreamType.LIVE : MediaStreamType.BUFFERED,
    // Segments IPTV : MPEG-TS dans la grande majorité des cas.
    hlsSegmentFormat: hls ? MediaHlsSegmentFormat.TS : undefined,
    hlsVideoSegmentFormat: hls ? MediaHlsVideoSegmentFormat.MPEG2_TS : undefined,
    streamDuration: media.durationSeconds,
    metadata: media.isLive
      ? { type: 'generic', title: media.title, images }
      : media.seriesTitle
        ? { type: 'tvShow', title: media.title, seriesTitle: media.seriesTitle, images }
        : { type: 'movie', title: media.title, images },
  };
}

/** Ouvre (ou réutilise) la session Cast vers cet appareil. */
async function connect(deviceId: string): Promise<CastSession> {
  const sessions = GoogleCast.getSessionManager();
  const current = await sessions.getCurrentCastSession().catch(() => null);
  if (current) {
    const device = await current.getCastDevice().catch(() => null);
    if (device?.deviceId === deviceId) return current;
    await sessions.endCurrentSession(true).catch(() => undefined);
  }
  return new Promise<CastSession>((resolve, reject) => {
    const subscriptions: { remove: () => void }[] = [];
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      subscriptions.forEach((s) => s.remove());
      fn();
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error('Le Chromecast ne répond pas (délai dépassé). Vérifiez qu’il est allumé sur le même Wi-Fi.'))),
      SESSION_TIMEOUT_MS,
    );
    subscriptions.push(
      sessions.onSessionStarted((session) => finish(() => resolve(session))),
      sessions.onSessionResumed((session) => finish(() => resolve(session))),
      sessions.onSessionStartFailed((_, error) =>
        finish(() => reject(new Error(`Connexion au Chromecast refusée${error ? ` : ${error}` : ''}.`))),
      ),
    );
    sessions.startSession(deviceId).then(
      (started) => {
        if (!started) finish(() => reject(new Error('Impossible de démarrer la session Cast sur cet appareil.')));
      },
      (error: unknown) =>
        finish(() => reject(error instanceof Error ? error : new Error('Impossible de démarrer la session Cast.'))),
    );
  });
}

/**
 * Connecte l'appareil, envoie le média (titre, affiche, position de départ) et
 * renvoie le contrôleur de lecture distant.
 */
export async function castToGoogleDevice(deviceId: string, media: CastMedia): Promise<CastController> {
  if (!(await isGoogleCastAvailable())) {
    throw new Error('Google Cast indisponible sur cet appareil (services Google Play absents ou application non compilée avec EAS).');
  }
  const session = await connect(deviceId);
  const client = session.getClient();
  await client.loadMedia({
    mediaInfo: buildMediaInfo(media),
    autoplay: true,
    startTime: media.isLive ? undefined : Math.max(0, Math.floor(media.startTime)),
  });
  const sessions = GoogleCast.getSessionManager();

  return {
    play: () => client.play(),
    pause: () => client.pause(),
    seekTo: (seconds) => client.seek({ position: seconds }),
    // Volume de l'appareil (et non du flux) : même effet que les touches de la TV.
    setVolume: async (volume) => session.setVolume(volume),
    stop: async () => {
      await client.stop().catch(() => undefined);
      await sessions.endCurrentSession(true).catch(() => undefined);
    },
    watch: (onState) => {
      const subs: { remove: () => void }[] = [];
      try {
        subs.push(
          client.onMediaProgressUpdated((position, duration) => onState({ position, duration: duration || 0 })),
          client.onMediaStatusUpdated((status) => {
            if (!status) return;
            const state = status.playerState;
            onState({
              playing: state === MediaPlayerState.PLAYING || state === MediaPlayerState.BUFFERING || state === MediaPlayerState.LOADING,
              volume: typeof status.volume === 'number' ? status.volume : null,
              ended: state === MediaPlayerState.IDLE && status.idleReason === MediaPlayerIdleReason.FINISHED,
            });
          }),
          sessions.onSessionEnded(() => onState({ ended: true, playing: false })),
        );
      } catch {
        // Statut indisponible : les commandes restent utilisables.
      }
      return () => subs.forEach((s) => s.remove());
    },
  };
}
