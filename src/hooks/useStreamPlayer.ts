import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { useEventListener } from 'expo';
import { useVideoPlayer, type BufferOptions, type VideoPlayer, type VideoSource } from 'expo-video';

import {
  bestCompatibleTrack,
  failedTrackId,
  isAudioDecoderError,
  isCinemaCodecTrack,
  manualAudio,
  trackKey,
} from '@/components/player/audioCompat';
import { playerControls } from '@/components/player/playerControls';
import {
  capConnection,
  capHeightFor,
  ensureBandwidthEstimate,
  getBandwidthEstimate,
  isHlsUrl,
  noteSlowPlayback,
  qualityName,
  sizeForHeight,
} from '@/services/player/adaptiveBitrateService';
import { applyLiveFormat } from '@/services/playback';
import { holdSecondaryWork } from '@/services/playbackPriority';
import { getDeviceSettings, useDeviceSettings } from '@/storage/deviceSettings';

/**
 * User-Agents envoyés sur Android : certains fournisseurs IPTV répondent 403 à
 * celui d'ExoPlayer / Media3. VLC d'abord, navigateur en repli après un 403.
 */
export const STREAM_USER_AGENTS = [
  'VLC/3.0.20 LibVLC/3.0.20',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
] as const;

/** Erreur « Source error Response code: 403 » (ou équivalent) remontée par le lecteur natif. */
const isForbidden = (message?: string) => !!message && /\b403\b|forbidden/i.test(message);

/**
 * Construit la source vidéo. HLS est déclaré explicitement pour les .m3u8 ;
 * pour le reste (MPEG-TS, MP4, MKV…) ExoPlayer détecte le conteneur. Sur
 * Android, l'en-tête `User-Agent` est toujours fourni (`agentIndex` : repli).
 */
export function buildVideoSource(uri: string, title?: string, agentIndex = 0): VideoSource {
  const userAgent = STREAM_USER_AGENTS[Math.min(agentIndex, STREAM_USER_AGENTS.length - 1)];
  return {
    uri,
    contentType: isHlsUrl(uri) ? 'hls' : 'auto',
    metadata: title ? { title } : undefined,
    headers: Platform.OS === 'android' ? { 'User-Agent': userAgent } : undefined,
  };
}

/**
 * Tampon Android (ExoPlayer) : démarrage dès 1 s de vidéo reçue, gros tampon constitué ensuite.
 *
 * Cible : `bufferForPlaybackMs` 1 000 / `bufferForPlaybackAfterRebufferMs` 2 000 /
 * `minBufferMs` 12 000 / `maxBufferMs` 45 000. expo-video 58 n'expose que les réglages
 * ci-dessous (voir `VideoPlayerLoadControl.kt`), d'où l'équivalent le plus proche :
 * - `preferredForwardBufferDuration` : `minBufferMs` = `maxBufferMs` = 45 s (chargement continu
 *   jusqu'à 45 s d'avance ; pas de seuil bas distinct de 12 s) ;
 * - `minBufferForPlayback` : `bufferForPlaybackMs` ET `bufferForPlaybackAfterRebufferMs` = 1 s
 *   (pas de valeur distincte après coupure) ;
 * - plafond mémoire de 100 Mo : 45 s de 4K (~40 Mb/s) dépasseraient 220 Mo et satureraient la RAM
 *   des box Android TV ; le tampon s'arrête au premier des deux seuils (durée ou taille).
 * iOS : `waitsToMinimizeStalling: false` (lecture immédiate, équivalent
 * `automaticallyWaitsToMinimizeStalling = false`).
 */
const STARTUP_BUFFER: BufferOptions =
  Platform.OS === 'android'
    ? {
        preferredForwardBufferDuration: 45,
        minBufferForPlayback: 1,
        maxBufferBytes: 100 * 1024 * 1024,
        prioritizeTimeOverSizeThreshold: false,
      }
    : { waitsToMinimizeStalling: false };

/** Positionne la lecture (le lecteur natif se pilote par affectation). */
const seekTo = (player: VideoPlayer, seconds: number) => {
  player.currentTime = seconds;
};

/** Démarrage plus long : la qualité est abaissée d'un palier (direct / HLS). */
const START_TIMEOUT_MS = 3000;
/** Fichier VOD (.mkv, .mp4…) : délai de démarrage toléré avant de signaler un fichier trop lourd. */
const VOD_START_TIMEOUT_MS = 4000;
const isVodFile = (url: string) => /\.(mkv|mp4|m4v|avi|mov|webm)(\?|#|$)/i.test(url) && !isHlsUrl(url);
/** Plus de 2 coupures (mise en mémoire tampon) en 30 s : palier inférieur. */
const STALL_WINDOW_MS = 30_000;
const MAX_STALLS = 2;

/** Message discret affiché par le lecteur (`id` change à chaque nouveau message). */
export interface PlayerNotice {
  id: number;
  text: string;
}

/** Hauteurs distinctes des variantes lisibles, de la meilleure à la plus faible. */
function variantHeights(player: VideoPlayer): number[] {
  const heights = player.availableVideoTracks
    .filter((t) => t.isSupported !== false && t.size?.height > 0)
    .map((t) => t.size.height);
  return [...new Set(heights)].sort((a, b) => b - a);
}

/**
 * Lecteur unique réutilisé pour toutes les chaînes : changer d'URL remplace la
 * source sans recréer le lecteur natif (zapping rapide, aperçu -> plein écran
 * sans coupure). `startAt` (secondes) reprend la lecture à une position donnée.
 *
 * `adaptive` : qualité adaptée au débit (voir `adaptiveBitrateService`) :
 * - Auto : HLS (.m3u8) privilégié pour le direct Xtream, repli sur l'URL
 *   d'origine si le serveur le refuse ; plafond initial selon le débit mesuré ;
 * - anti-buffering : démarrage > 3 s ou > 2 coupures en 30 s → variante
 *   inférieure (position conservée) et message « Connexion lente détectée ».
 */
export function useStreamPlayer(
  uri: string | null | undefined,
  title?: string,
  startAt = 0,
  { adaptive = false }: { adaptive?: boolean } = {},
) {
  const player = useVideoPlayer(null, (p) => {
    p.timeUpdateEventInterval = 1;
    p.bufferOptions = STARTUP_BUFFER;
  });
  const settings = useDeviceSettings();
  const [notice, setNotice] = useState<PlayerNotice | null>(null);
  /** URL dont toutes les pistes audio sont en codec « cinéma » non décodable (TrueHD / DTS…). */
  const [audioUnsupportedFor, setAudioUnsupportedFor] = useState<string | null>(null);
  const session = useRef({
    /** URL demandée et URL réellement lue (HLS privilégié). */
    original: '',
    url: '',
    /** URL dont la variante HLS a échoué : lues telles quelles. */
    hlsRefused: new Set<string>(),
    started: false,
    stalls: [] as number[],
    cap: null as number | null,
    minimumNoticeShown: false,
    startTimer: null as ReturnType<typeof setTimeout> | null,
    token: 0,
    /** User-Agent utilisé (index dans `STREAM_USER_AGENTS`) ; conservé lors du repli 403. */
    agentIndex: 0,
    keepAgent: false,
    /** Pistes audio en échec de décodage pour l'URL en cours (clé `trackKey`). */
    badAudio: new Set<string>(),
    /** Position de reprise après une bascule de piste audio (rechargement du flux). */
    resumeAt: null as number | null,
    /** Bascules audio tentées pour l'URL en cours (borne : nombre de pistes). */
    audioRetries: 0,
  });

  const notify = (text: string) => setNotice((n) => ({ id: (n?.id ?? 0) + 1, text }));

  const clearStartTimer = () => {
    const s = session.current;
    if (s.startTimer) clearTimeout(s.startTimer);
    s.startTimer = null;
  };

  /** Palier inférieur disponible (4K → 1080p → 720p → SD), position conservée. */
  const downgrade = () => {
    const s = session.current;
    if (!adaptive || getDeviceSettings().videoQuality !== 'auto') return;
    const heights = variantHeights(player);
    if (heights.length < 2) {
      // Fichier VOD à qualité unique (1440p / 4K lourd) : aucune variante à choisir dans le flux,
      // bandeau discret (une fois) pour proposer une version plus légère ou le lecteur externe.
      const height = player.videoTrack?.size?.height ?? heights[0] ?? 0;
      if (isVodFile(s.url) && !s.minimumNoticeShown) {
        s.minimumNoticeShown = true;
        notify(
          height > 1080
            ? `Fichier ${height >= 2000 ? '4K' : `${height}p`} lourd pour la connexion : préférez une version 1080p / 720p ou le lecteur externe`
            : 'Connexion lente détectée : chargement du fichier en cours…',
        );
      }
      return;
    }
    const current = Math.min(player.videoTrack?.size?.height || Infinity, s.cap ?? Infinity, heights[0]);
    const next = heights.find((h) => h < current);
    if (next === undefined) {
      if (!s.minimumNoticeShown) notify('Connexion lente détectée : qualité déjà au minimum');
      s.minimumNoticeShown = true;
      return;
    }
    const position = player.currentTime;
    s.cap = next;
    playerControls.setMaxResolution(player, sizeForHeight(next));
    if (position > 0 && Math.abs(player.currentTime - position) > 3) playerControls.seekTo(player, position);
    noteSlowPlayback(next);
    notify(`Connexion lente détectée : passage en ${qualityName(next)}`);
  };

  const load = useCallback(() => {
    const s = session.current;
    const token = ++s.token;
    clearStartTimer();
    if (!uri) {
      player.pause();
      void player.replaceAsync(null);
      return;
    }
    // Priorité au flux : TMDB, EPG, synchro et rafraîchissements attendent 3 s.
    holdSecondaryWork();
    // Ancien flux coupé tout de suite (pas de son ni de téléchargement en double pendant le
    // changement) ; `replaceAsync` réutilise ensuite le même lecteur natif : aucune fuite.
    if (s.url) player.pause();
    const prefs = getDeviceSettings();
    const preferHls = adaptive && prefs.videoQuality === 'auto' && prefs.liveFormat === 'auto' && !s.hlsRefused.has(uri);
    const url = preferHls ? applyLiveFormat(uri, 'm3u8') : uri;
    const agentIndex = s.keepAgent ? s.agentIndex : 0;
    // Nouveau média : les pistes en échec de l'ancien ne comptent plus.
    if (uri !== s.original) {
      s.badAudio = new Set();
      s.audioRetries = 0;
    }
    const resumeAt = s.resumeAt ?? startAt;
    s.resumeAt = null;
    Object.assign(s, {
      original: uri,
      url,
      started: false,
      stalls: [],
      minimumNoticeShown: false,
      agentIndex,
      keepAgent: false,
    });

    void (async () => {
      if (adaptive) {
        // Mesure AVANT la lecture (une seule connexion au serveur IPTV à la fois).
        const measure = prefs.videoQuality === 'auto' && !prefs.dataSaver && isHlsUrl(url);
        const estimate = measure ? await ensureBandwidthEstimate(url) : getBandwidthEstimate();
        if (token !== s.token) return;
        s.cap = capHeightFor(prefs.videoQuality, capConnection(estimate), prefs.dataSaver);
        playerControls.setMaxResolution(player, sizeForHeight(s.cap));
      }
      await player.replaceAsync(buildVideoSource(url, title, agentIndex));
      if (token !== s.token) return;
      if (resumeAt > 0) seekTo(player, resumeAt);
      player.play();
      if (adaptive) {
        s.startTimer = setTimeout(
          () => {
            s.startTimer = null;
            if (!s.started && token === s.token) downgrade();
          },
          isVodFile(url) ? VOD_START_TIMEOUT_MS : START_TIMEOUT_MS,
        );
      }
    })().catch((error: unknown) =>
      // Message seul, URL masquées : une URL de flux Xtream contient l'identifiant et le mot de passe.
      console.warn(
        '[player] chargement impossible',
        (error instanceof Error ? error.message : String(error)).replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url masquée]'),
      ),
    );
    // Le titre, la position de départ et les réglages ne justifient pas de recharger le flux.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player, uri]);

  useEffect(load, [load]);
  useEffect(() => clearStartTimer, []);

  // Qualité ou économie de données changées (Paramètres, panneau du lecteur) : plafond réappliqué.
  useEffect(() => {
    if (!adaptive) return;
    const s = session.current;
    s.cap = capHeightFor(settings.videoQuality, capConnection(getBandwidthEstimate()), settings.dataSaver);
    playerControls.setMaxResolution(player, sizeForHeight(s.cap));
  }, [adaptive, player, settings.videoQuality, settings.dataSaver]);

  /**
   * Pistes chargées : si la piste active est en codec « cinéma » (TrueHD / DTS / E-AC3)
   * et qu'une piste standard (AAC, AC3, MP3, Opus, VF…) existe, on bascule dessus,
   * sauf choix manuel dans « Pistes & Qualité ».
   */
  useEventListener(player, 'availableAudioTracksChange', ({ availableAudioTracks }) => {
    if (manualAudio.has(player) || availableAudioTracks.length < 2) return;
    const s = session.current;
    const current = player.audioTrack;
    const currentBad = !!current && (s.badAudio.has(trackKey(current)) || isCinemaCodecTrack(current));
    if (current && !currentBad) return;
    const best = bestCompatibleTrack(availableAudioTracks, s.badAudio);
    if (!best || isCinemaCodecTrack(best) || (current && trackKey(best) === trackKey(current))) return;
    playerControls.setAudioTrack(player, best);
  });

  /**
   * Erreur du décodeur audio (`MediaCodecAudioRenderer`, `NO_UNSUPPORTED_SUBTYPE`…) :
   * la piste fautive est écartée, une autre piste est sélectionnée et le flux est
   * relancé à la même position. Plus aucune piste lisible : `audioUnsupported`.
   */
  const recoverAudio = (message: string): boolean => {
    const s = session.current;
    if (!isAudioDecoderError(message)) return false;
    const tracks = player.availableAudioTracks;
    const failedId = failedTrackId(message);
    const failed = tracks.find((t) => t.id && t.id === failedId) ?? player.audioTrack;
    if (failed) s.badAudio.add(trackKey(failed));
    const next = bestCompatibleTrack(tracks, s.badAudio);
    if (!next || (failed && trackKey(next) === trackKey(failed)) || s.audioRetries >= tracks.length) {
      setAudioUnsupportedFor(s.original);
      return true;
    }
    s.audioRetries += 1;
    const position = player.currentTime;
    s.resumeAt = position > 0 ? position : startAt;
    s.keepAgent = true;
    playerControls.setAudioTrack(player, next);
    notify(`Son non pris en charge : bascule sur la piste « ${next.name || next.label || next.language} »`);
    load();
    return true;
  };

  useEventListener(player, 'statusChange', ({ status, error }) => {
    const s = session.current;
    if (status === 'error' && Platform.OS === 'android' && error?.message && recoverAudio(error.message)) return;
    if (status === 'readyToPlay') {
      if (!s.started) {
        s.started = true;
        clearStartTimer();
      }
      return;
    }
    if (status === 'loading' && s.started) {
      // Mise en mémoire tampon en cours de lecture = coupure.
      const now = Date.now();
      s.stalls = [...s.stalls.filter((t) => now - t < STALL_WINDOW_MS), now];
      if (s.stalls.length > MAX_STALLS) {
        s.stalls = [];
        downgrade();
      }
      return;
    }
    if (status === 'error' && Platform.OS === 'android' && isForbidden(error?.message) && s.agentIndex === 0) {
      // 403 : User-Agent refusé par le fournisseur, relance unique avec le second User-Agent.
      s.agentIndex = 1;
      s.keepAgent = true;
      load();
      return;
    }
    if (status === 'error' && s.url !== s.original) {
      // Le serveur refuse le HLS : retour au format de la playlist.
      s.hlsRefused.add(s.original);
      load();
    }
  });

  return { player, reload: load, notice, audioUnsupported: !!uri && audioUnsupportedFor === uri };
}
