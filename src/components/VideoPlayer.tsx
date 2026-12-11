import { memo, useCallback, useEffect, useRef, useState, type Ref, type RefObject } from 'react';
import {
  ActivityIndicator,
  Animated,
  FlatList,
  Modal,
  PanResponder,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  useTVEventHandler,
  useWindowDimensions,
  View,
  type HostInstance,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useEvent } from 'expo';
import * as Brightness from 'expo-brightness';
import * as ScreenOrientation from 'expo-screen-orientation';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { VideoView, type VideoPlayer as ExpoVideoPlayer, type VideoTrack } from 'expo-video';

import { Focusable } from './Focusable';
import { EpgProgressBar, formatRange } from './epg/EpgViews';
import { LiveProgrammeBar, PlayerProgressBar } from './player/PlayerProgressBar';
import { SeekHud, useTvSeekAccumulator } from './player/SeekBar';
import { TracksPanel } from './player/TracksPanel';
import { isAudioDecoderError } from './player/audioCompat';
import {
  FocusSentinel,
  requestFocus,
  useDirectionalSentinels,
  useFocusSentinels,
  type FocusDirection,
} from './player/tvFocus';
import { effectiveDuration, playerControls } from './player/playerControls';
import { useDeviceType } from '@/hooks/useDeviceType';
import { onCastCommand, onCastIncoming } from '@/services/cast/castService';
import type { PlayerNotice } from '@/hooks/useStreamPlayer';
import { findItem, findItemIndex, neighbourItem } from '@/store/catalogStore';
import { colors } from '@/theme';
import type { CatalogItem, EpgProgramme } from '@/types/models';
import { LIST_PERFORMANCE } from '@/utils/listPerformance';

const OVERLAY_TIMEOUT_MS = 4000;
/** Lecture relancée au bouton OK / ⏯ de la télécommande : overlay masqué après 3 s. */
const OVERLAY_AFTER_PLAY_MS = 3000;
/** Un seul basculement Lecture / Pause par appui (touche reçue par plusieurs écouteurs). */
const OK_DEBOUNCE_MS = 700;
/** Fondu d'apparition / disparition de l'overlay (thread natif). */
const OVERLAY_FADE_MS = 180;
/** Bandeau OSD affiché après un changement de chaîne. */
const CHANNEL_OSD_MS = 2500;
/** Direct : une seule action par appui (sentinelle de focus + useTVEventHandler), cadence max en appui maintenu. */
const ZAP_DEBOUNCE_MS = 250;
/** Mobile, direct : glissement vertical minimal (px) au centre de l'écran pour zapper. */
const SWIPE_ZAP_MIN_DY = 60;
const CHANNEL_ROW_HEIGHT = 60;
const TOP_GRADIENT = ['rgba(0,0,0,0.85)', 'rgba(0,0,0,0.45)', 'rgba(0,0,0,0)'] as const;
const BOTTOM_GRADIENT = ['rgba(0,0,0,0)', 'rgba(0,0,0,0.55)', 'rgba(0,0,0,0.9)'] as const;
/** Double-tap (mobile). Les flèches TV utilisent les paliers 15 s / 30 s / 1 min (SeekBar). */
const SEEK_STEP_S = 10;
/** TV : durée d'affichage de la barre de progression après un saut, overlay masqué. */
const SEEK_HUD_MS = 1800;
/** Boutons rapides autour de Lecture / Pause (et touches ⏪ ⏩ de la télécommande). */
const QUICK_BACK_S = 15;
const QUICK_FORWARD_S = 30;
const DOUBLE_TAP_MS = 280;

/** Plein écran : couvre tout le parent (absoluteFillObject n'existe plus en RN 0.88). */
const FILL = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } as const;

export type AspectRatioMode = 'fit' | 'fill' | '16:9';
const RATIO_LABELS: Record<AspectRatioMode, string> = { fit: 'Ajuster', fill: 'Remplir', '16:9': '16:9' };

/** Direct : chaînes de la catégorie active (zapping aux flèches / boutons / glissement, mini-liste). */
export interface LiveChannelNav {
  channels: readonly CatalogItem[];
  currentId: string;
  categoryName?: string;
  /** Changement de chaîne demandé par le lecteur (zapping, rappel, mini-liste). */
  onSelect: (item: CatalogItem) => void;
}

export interface VideoPlayerProps {
  player: ExpoVideoPlayer;
  title: string;
  /** Ligne sous le titre : série et épisode, catégorie de la chaîne… (direct : remplacée par le programme EPG). */
  subtitle?: string;
  /** Programme en cours (live) : titre, horaires et progression dans l'overlay. */
  programme?: EpgProgramme;
  isLive: boolean;
  fullscreen: boolean;
  onRequestFullscreen?: () => void;
  onExitFullscreen?: () => void;
  /** Direct, plein écran : zapping et mini-liste des chaînes de la catégorie. */
  channelNav?: LiveChannelNav;
  onRetry?: () => void;
  /** Ouvre le flux courant dans un lecteur externe (VLC, MX Player…). */
  onOpenExternal?: () => void;
  /** Aucune piste audio décodable (Dolby TrueHD / DTS) : écran dédié avec lecteur externe. */
  audioUnsupported?: boolean;
  /** « Changer de source » : retour au choix du média / de la version. */
  onChangeSource?: () => void;
  /** Mobile : bouton Cast (TV ICNTV du foyer, Chromecast / DLNA, partage). */
  onCast?: () => void;
  /** Message discret du lecteur (ex. « Connexion lente détectée : passage en 720p »). */
  notice?: PlayerNotice | null;
  /** Durée catalogue / TMDB (secondes) : permet le seek si le flux ne remonte pas sa durée. */
  knownDuration?: number;
  /** Style du conteneur en mode aperçu. */
  style?: StyleProp<ViewStyle>;
}

/**
 * Lecteur universel. Le lecteur natif (`player`) est créé par le parent via
 * `useStreamPlayer` : l'aperçu et le plein écran affichent le même flux, seule
 * la vue change (pas de rechargement).
 */
export function VideoPlayer(props: VideoPlayerProps) {
  const { player, fullscreen, onRequestFullscreen, onExitFullscreen, style } = props;
  // Retour (télécommande / Android) : ferme d'abord un panneau ouvert, puis le lecteur.
  const backRef = useRef<(() => boolean) | null>(null);

  // Lecture castée depuis un téléphone (TV) : pause et sortie du plein écran.
  const exitRef = useRef(onExitFullscreen);
  useEffect(() => {
    exitRef.current = fullscreen ? onExitFullscreen : undefined;
  });
  useEffect(
    () =>
      onCastIncoming(() => {
        player.pause();
        exitRef.current?.();
      }),
    [player],
  );
  // Pilotage depuis le téléphone (mini-contrôleur « Ma TV ICNTV ») : lecteur plein écran uniquement.
  useEffect(
    () =>
      onCastCommand((command) => {
        if (!exitRef.current) return;
        switch (command.action) {
          case 'play':
            player.play();
            return;
          case 'pause':
            player.pause();
            return;
          case 'seek':
            playerControls.seekTo(player, command.value);
            return;
          case 'volume':
            playerControls.setVolume(player, Math.min(1, Math.max(0, command.value)));
            return;
          case 'stop':
            player.pause();
            exitRef.current();
            return;
        }
      }),
    [player],
  );

  return (
    <>
      <Pressable
        focusable={false}
        onPress={onRequestFullscreen}
        style={[styles.preview, style]}
        accessibilityLabel="Agrandir la vidéo"
      >
        {/* Une seule VideoView à la fois par lecteur. */}
        {!fullscreen ? (
          <VideoView player={player} style={StyleSheet.absoluteFill} nativeControls={false} contentFit="contain" />
        ) : null}
        <PlayerStatus player={player} onRetry={props.onRetry} audioUnsupported={props.audioUnsupported} compact />
      </Pressable>

      <Modal
        visible={fullscreen}
        animationType="fade"
        onRequestClose={() => {
          if (backRef.current?.()) return;
          onExitFullscreen?.();
        }}
        statusBarTranslucent
        navigationBarTranslucent
        supportedOrientations={['landscape', 'landscape-left', 'landscape-right', 'portrait']}
      >
        {fullscreen ? <FullscreenPlayer {...props} backRef={backRef} /> : null}
      </Modal>
    </>
  );
}

// --- Indicateurs de chargement / erreur ------------------------------------------

function PlayerStatus({
  player,
  onRetry,
  onOpenExternal,
  onChangeSource,
  audioUnsupported,
  compact,
}: {
  player: ExpoVideoPlayer;
  onRetry?: () => void;
  onOpenExternal?: () => void;
  onChangeSource?: () => void;
  audioUnsupported?: boolean;
  compact?: boolean;
}) {
  const { status, error } = useEvent(player, 'statusChange', { status: player.status, error: undefined });
  if (audioUnsupported && status === 'error') {
    return (
      <View style={styles.statusLayer}>
        <Text style={styles.errorText}>
          Format audio cinéma (Dolby TrueHD / DTS) non pris en charge par cet appareil
        </Text>
        {!compact ? (
          <View style={styles.statusActions}>
            {onOpenExternal ? (
              <Focusable onPress={onOpenExternal} style={[styles.pill, styles.pillPrimary]} hasTVPreferredFocus>
                <Text style={styles.pillText}>Ouvrir dans VLC / Lecteur externe (Son compatible)</Text>
              </Focusable>
            ) : null}
            {onChangeSource ? (
              <Focusable onPress={onChangeSource} style={styles.pill} hasTVPreferredFocus={!onOpenExternal}>
                <Text style={styles.pillText}>Changer de source</Text>
              </Focusable>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  }
  // Erreur de décodeur audio en cours de récupération (bascule de piste) : pas d'écran bloquant.
  if (status === 'loading' || (status === 'error' && isAudioDecoderError(error?.message))) {
    return (
      <View style={styles.statusLayer} pointerEvents="none">
        <ActivityIndicator size={compact ? 'small' : 'large'} color={colors.text} />
      </View>
    );
  }
  if (status === 'error') {
    return (
      <View style={styles.statusLayer}>
        <Text style={styles.errorText}>
          Lecture impossible{error?.message && !compact ? ` : ${error.message}` : ''}
        </Text>
        {onRetry && !compact ? (
          <Focusable onPress={onRetry} style={styles.pill} hasTVPreferredFocus>
            <Text style={styles.pillText}>Réessayer</Text>
          </Focusable>
        ) : null}
      </View>
    );
  }
  return null;
}

// --- Plein écran ---------------------------------------------------------------

/** `tracks` = panneau « Pistes & Qualité » ; `ratio` = choix du cadrage ; `channels` = mini-liste des chaînes. */
type Picker = 'tracks' | 'ratio' | 'channels' | null;

function FullscreenPlayer({
  player,
  title,
  subtitle,
  programme,
  isLive,
  onExitFullscreen,
  channelNav,
  onRetry,
  onOpenExternal,
  onCast,
  notice,
  knownDuration = 0,
  audioUnsupported,
  onChangeSource,
  backRef,
}: VideoPlayerProps & { backRef: RefObject<(() => boolean) | null> }) {
  const { isTV } = useDeviceType();
  const { width, height } = useWindowDimensions();
  const [overlayVisible, setOverlayVisible] = useState(true);
  /** Reste `true` pendant le fondu de sortie : l'overlay n'est démonté qu'une fois invisible. */
  const [overlayMounted, setOverlayMounted] = useState(true);
  const [overlayOpacity] = useState(() => new Animated.Value(1));
  const [activity, setActivity] = useState(0); // incrémenté à chaque interaction
  const [picker, setPicker] = useState<Picker>(null);
  const [ratio, setRatio] = useState<AspectRatioMode>('fit');
  const [toast, setToast] = useState<string | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  /** Bandeau OSD de la chaîne (horodatage du dernier zapping), `null` = masqué. */
  const [osd, setOsd] = useState<number | null>(null);
  /** Overlay ouvert par OK / ⏯ : focus sur Lecture / Pause et masquage après 3 s en lecture. */
  const [playFocus, setPlayFocus] = useState(false);

  useEffect(() => {
    backRef.current = () => {
      if (!picker) return false;
      setPicker(null);
      return true;
    };
    return () => {
      backRef.current = null;
    };
  }, [backRef, picker]);

  const { isPlaying } = useEvent(player, 'playingChange', { isPlaying: player.playing });

  // Stable : transmis à la barre de progression mémorisée (sinon elle serait re-rendue à chaque appui).
  const bumpActivity = useCallback(() => setActivity((a) => a + 1), []);
  const showOverlay = () => {
    setOverlayMounted(true);
    setOverlayVisible(true);
    bumpActivity();
  };
  const hideOverlay = () => {
    setOverlayVisible(false);
    setPlayFocus(false);
  };
  const flash = (message: string) => setToast(message);

  // Apparition / disparition en fondu (180 ms, thread natif) ; démontage à la fin du fondu de sortie.
  useEffect(() => {
    const animation = Animated.timing(overlayOpacity, {
      toValue: overlayVisible ? 1 : 0,
      duration: OVERLAY_FADE_MS,
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished && !overlayVisible) setOverlayMounted(false);
    });
    return () => animation.stop();
  }, [overlayOpacity, overlayVisible]);

  // Masquage automatique après 4 s d'inactivité (3 s après une reprise au bouton OK), sauf en
  // pause, menu ouvert ou déplacement dans la barre.
  useEffect(() => {
    if (!overlayVisible || picker || scrubbing || !isPlaying) return;
    const timer = setTimeout(
      () => {
        setOverlayVisible(false);
        setPlayFocus(false);
      },
      playFocus ? OVERLAY_AFTER_PLAY_MS : OVERLAY_TIMEOUT_MS,
    );
    return () => clearTimeout(timer);
  }, [overlayVisible, picker, scrubbing, isPlaying, activity, playFocus]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 1200);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (osd === null) return;
    const timer = setTimeout(() => setOsd(null), CHANNEL_OSD_MS);
    return () => clearTimeout(timer);
  }, [osd]);

  // Mobile : paysage forcé pendant la lecture plein écran.
  useEffect(() => {
    if (isTV) return;
    void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => undefined);
    return () => {
      void ScreenOrientation.unlockAsync().catch(() => undefined);
      void Brightness.restoreSystemBrightnessAsync().catch(() => undefined);
    };
  }, [isTV]);

  // Stable : transmis à la barre de progression mémorisée (OK sur la barre = Lecture / Pause).
  const togglePlay = useCallback(() => {
    if (player.playing) player.pause();
    else player.play();
  }, [player]);

  /**
   * Bouton central (OK / select) ou ⏯ de la télécommande, overlay masqué : bascule
   * immédiate Lecture ↔ Pause, puis overlay affiché avec le focus sur Lecture / Pause
   * (masqué après 3 s si la lecture reprend, laissé affiché en pause).
   */
  const okGateRef = useRef(0);
  const toggleFromRemote = () => {
    const now = Date.now();
    if (now - okGateRef.current < OK_DEBOUNCE_MS) return;
    okGateRef.current = now;
    togglePlay();
    setPlayFocus(true);
    showOverlay();
  };

  const seek = (seconds: number) => {
    if (isLive) return;
    playerControls.seekTo(player, player.currentTime + seconds, knownDuration);
    flash(seconds > 0 ? `⏩ +${seconds} s` : `⏪ ${seconds} s`);
  };

  // --- Direct : zapping -----------------------------------------------------------
  const canZap = isLive && !!channelNav && channelNav.channels.length > 0;
  const currentChannelId = channelNav?.currentId ?? null;
  // Rappel « dernière chaîne » : la chaîne regardée juste avant la chaîne en cours.
  const recallRef = useRef({ previous: null as string | null, current: currentChannelId });
  useEffect(() => {
    const r = recallRef.current;
    if (!currentChannelId || currentChannelId === r.current) return;
    r.previous = r.current;
    r.current = currentChannelId;
  }, [currentChannelId]);

  // Une même touche peut arriver deux fois (sentinelle de focus + useTVEventHandler) : un seul zapping.
  const zapGateRef = useRef(0);
  const passZapGate = () => {
    const now = Date.now();
    if (now - zapGateRef.current < ZAP_DEBOUNCE_MS) return false;
    zapGateRef.current = now;
    return true;
  };

  const selectChannel = (item: CatalogItem) => {
    if (!channelNav || item.id === channelNav.currentId) return;
    channelNav.onSelect(item);
    setOsd(Date.now());
  };
  const zap = (direction: 1 | -1) => {
    if (!canZap) return;
    // Index `itemsById` précalculé : chaîne voisine en O(1), en boucle dans la catégorie.
    const next = neighbourItem(channelNav.channels, channelNav.currentId, direction);
    if (next) selectChannel(next);
  };
  const recallChannel = () => {
    if (!canZap) return;
    const previous = findItem(channelNav.channels, recallRef.current.previous);
    if (previous) selectChannel(previous);
    else flash('Aucune chaîne précédente');
  };
  const openChannelList = () => {
    if (!canZap) return;
    setOverlayVisible(false);
    setPicker('channels');
  };
  /** Direct, overlay masqué : ▲ = suivante, ▼ = précédente, ◀ = dernière chaîne, ▶ = mini-liste. */
  const onLiveKey = (direction: FocusDirection) => {
    if (!passZapGate()) return;
    if (direction === 'up') zap(1);
    else if (direction === 'down') zap(-1);
    else if (direction === 'left') recallChannel();
    else openChannelList();
  };

  // Télécommande Android TV (événements d'appui uniquement, pas de relâchement).
  useTVEventHandler((event) => {
    // 0 = appui, 1 = relâchement (typé string côté TS, entier côté natif).
    if (Number(event.eventKeyAction) === 1) return;
    switch (event.eventType) {
      case 'playPause':
      case 'play':
      case 'pause':
        toggleFromRemote();
        return;
      case 'channelUp':
      case 'next':
        if (passZapGate()) zap(1);
        return;
      case 'channelDown':
      case 'previous':
        if (passZapGate()) zap(-1);
        return;
      case 'fastForward':
      case 'rewind':
        // TV : overlay masqué → HiddenOverlaySeek ; barre focalisée → TvSeekBar (saut cumulé, HUD).
        if (isTV && !isLive) {
          if (overlayVisible) bumpActivity();
          return;
        }
        seek(event.eventType === 'fastForward' ? QUICK_FORWARD_S : -QUICK_BACK_S);
        return;
    }
    // Mini-liste des chaînes ouverte : ▲ / ▼ / OK y naviguent.
    if (picker === 'channels') return;
    if (overlayVisible) {
      // Les flèches naviguent dans l'overlay (◀ / ▶ sur la barre = seek) : on prolonge son affichage.
      bumpActivity();
      return;
    }
    // Overlay masqué : flèches gérées par HiddenOverlaySeek (VOD) / HiddenOverlayLive (direct) ;
    // OK = Lecture / Pause immédiate.
    if (event.eventType === 'select') toggleFromRemote();
  });

  const gestures = useMobileGestures({
    width,
    height,
    player,
    enabled: !isTV,
    onSingleTap: () => (overlayVisible ? hideOverlay() : showOverlay()),
    // Double-tap : au centre = Lecture / Pause, sur les côtés = -10 s / +10 s.
    onDoubleTap: (side) => {
      if (side === 'center') {
        togglePlay();
        showOverlay();
        return;
      }
      seek(side === 'left' ? -SEEK_STEP_S : SEEK_STEP_S);
    },
    onSwipeZap: canZap ? zap : undefined,
    onHud: flash,
  });

  const videoStyle =
    ratio === '16:9' ? [styles.ratio169, { maxHeight: height, maxWidth: (height * 16) / 9 }] : StyleSheet.absoluteFill;

  const currentChannel = channelNav ? findItem(channelNav.channels, channelNav.currentId) : null;

  return (
    <View style={styles.fullscreen}>
      <StatusBar hidden />
      <View style={styles.videoLayer}>
        <VideoView
          player={player}
          // Jamais de focus D-Pad sur la vidéo : il reste sur les zones de contrôle.
          focusable={false}
          style={videoStyle}
          nativeControls={false}
          contentFit={ratio === 'fit' ? 'contain' : ratio === 'fill' ? 'cover' : 'fill'}
        />
      </View>

      {/* Surface d'interaction : gestes tactiles, ou focus TV par sentinelles quand l'overlay est masqué. */}
      {isTV ? (
        !overlayVisible && picker !== 'channels' ? (
          isLive ? (
            <HiddenOverlayLive onKey={onLiveKey} onPress={toggleFromRemote} />
          ) : (
            <HiddenOverlaySeek player={player} knownDuration={knownDuration} onPress={toggleFromRemote} />
          )
        ) : null
      ) : (
        <View style={StyleSheet.absoluteFill} {...gestures.panHandlers} />
      )}

      <PlayerStatus
        player={player}
        onRetry={onRetry}
        onOpenExternal={onOpenExternal}
        onChangeSource={onChangeSource}
        audioUnsupported={audioUnsupported}
      />

      {notice ? <NoticeToast key={notice.id} text={notice.text} /> : null}

      {toast ? (
        <View style={styles.toast} pointerEvents="none">
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      ) : null}

      {/* Overlay affiché : il montre déjà le nom de la chaîne, le bandeau serait en double. */}
      {osd !== null && currentChannel && !overlayVisible && picker !== 'channels' ? (
        <ChannelOsd
          channel={currentChannel}
          number={findItemIndex(channelNav!.channels, currentChannel.id) + 1}
          categoryName={channelNav?.categoryName}
          programme={programme}
          isTV={isTV}
        />
      ) : null}

      {overlayMounted ? (
        <Animated.View
          style={[styles.overlayLayer, { opacity: overlayOpacity }]}
          pointerEvents={overlayVisible ? 'box-none' : 'none'}
        >
          <PlayerOverlay
            player={player}
            title={title}
            subtitle={subtitle}
            programme={programme}
            isLive={isLive}
            isPlaying={isPlaying}
            isTV={isTV}
            picker={picker}
            ratio={ratio}
            playFocus={isTV && playFocus}
            onActivity={bumpActivity}
            onScrubbingChange={setScrubbing}
            onTogglePlay={togglePlay}
            onSeek={seek}
            onZap={canZap ? zap : undefined}
            onOpenChannels={canZap ? openChannelList : undefined}
            onPicker={setPicker}
            onRatio={setRatio}
            onClose={() => onExitFullscreen?.()}
            onOpenExternal={onOpenExternal}
            onCast={isTV ? undefined : onCast}
            showCloseButton={!isTV}
            knownDuration={knownDuration}
          />
        </Animated.View>
      ) : null}

      {picker === 'channels' && channelNav ? (
        <ChannelListPanel
          channels={channelNav.channels}
          currentId={channelNav.currentId}
          categoryName={channelNav.categoryName}
          isTV={isTV}
          onSelect={(item) => {
            selectChannel(item);
            setPicker(null);
          }}
          onClose={() => setPicker(null)}
        />
      ) : null}
    </View>
  );
}

// --- Overlay de contrôles --------------------------------------------------------

interface OverlayProps {
  player: ExpoVideoPlayer;
  title: string;
  subtitle?: string;
  programme?: EpgProgramme;
  isLive: boolean;
  isPlaying: boolean;
  isTV: boolean;
  picker: Picker;
  ratio: AspectRatioMode;
  /** TV : overlay ouvert par OK / ⏯, le focus va sur Lecture / Pause (pas sur la barre). */
  playFocus: boolean;
  showCloseButton: boolean;
  knownDuration: number;
  onActivity: () => void;
  onScrubbingChange: (active: boolean) => void;
  onTogglePlay: () => void;
  onSeek: (seconds: number) => void;
  /** Direct : chaîne précédente (-1) / suivante (1). */
  onZap?: (direction: 1 | -1) => void;
  /** Direct : mini-liste « Chaînes de la catégorie ». */
  onOpenChannels?: () => void;
  onPicker: (picker: Picker) => void;
  onRatio: (ratio: AspectRatioMode) => void;
  onClose: () => void;
  onOpenExternal?: () => void;
  onCast?: () => void;
}

/** Libellé de résolution de la piste vidéo en cours (`1080p`, `4K`…). */
function resolutionLabel(track: VideoTrack | null): string | null {
  const h = track?.size?.height ?? 0;
  if (h <= 0) return null;
  if (h >= 2000) return '4K';
  if (h >= 1400) return '1440p';
  if (h >= 1000) return '1080p';
  if (h >= 700) return '720p';
  return `${h}p`;
}

/**
 * Contrôles par-dessus la vidéo : dégradés sombres en haut (titre, sous-titre,
 * badges Direct / résolution) et en bas (progression, boutons). Ne s'abonne pas
 * à `timeUpdate` : seule `PlayerProgressBar` suit la lecture.
 */
function PlayerOverlay({
  player,
  title,
  subtitle,
  programme,
  isLive,
  isPlaying,
  isTV,
  picker,
  ratio,
  playFocus,
  showCloseButton,
  knownDuration,
  onActivity,
  onScrubbingChange,
  onTogglePlay,
  onSeek,
  onZap,
  onOpenChannels,
  onPicker,
  onRatio,
  onClose,
  onOpenExternal,
  onCast,
}: OverlayProps) {
  // Événements rares (chargement, changement de qualité) : durée connue et badge de résolution à jour.
  useEvent(player, 'sourceLoad');
  const { videoTrack } = useEvent(player, 'videoTrackChange', { videoTrack: player.videoTrack });
  const resolution = resolutionLabel(videoTrack);

  const act = (fn: () => void) => () => {
    onActivity();
    fn();
  };

  // Overlay (ré)ouvert par OK / ⏯ : focus imposé sur Lecture / Pause, même si l'overlay
  // était encore monté (fondu de sortie en cours) et que `hasTVPreferredFocus` ne rejoue pas.
  const playRef = useRef<HostInstance>(null);
  useEffect(() => {
    if (!playFocus || picker) return;
    const timer = setTimeout(() => requestFocus(playRef), 0);
    return () => clearTimeout(timer);
  }, [playFocus, picker]);

  const ratioOptions = (Object.keys(RATIO_LABELS) as AspectRatioMode[]).map((r) => ({
    key: r,
    label: RATIO_LABELS[r],
    selected: ratio === r,
    onSelect: () => onRatio(r),
  }));

  const hasTimeline = !isLive && effectiveDuration(player, knownDuration) > 0;
  const subline = isLive
    ? programme
      ? `${programme.title} · ${formatRange(programme)}`
      : subtitle
    : subtitle;

  return (
    <View style={styles.overlay} pointerEvents="box-none">
      <LinearGradient colors={TOP_GRADIENT} style={styles.topBar} pointerEvents="box-none">
        <View style={styles.titleBlock}>
          {isLive || resolution ? (
            <View style={styles.badges}>
              {isLive ? (
                <View style={[styles.badge, styles.liveBadge]}>
                  <Text style={styles.badgeText}>● EN DIRECT</Text>
                </View>
              ) : null}
              {resolution ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{resolution}</Text>
                </View>
              ) : null}
            </View>
          ) : null}
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          {subline ? (
            <Text style={styles.subtitle} numberOfLines={1}>
              {subline}
            </Text>
          ) : null}
        </View>
        {onCast ? (
          <Focusable onPress={act(onCast)} style={styles.iconButton} accessibilityLabel="Caster : envoyer vers une TV">
            <Text style={styles.iconText}>📡</Text>
          </Focusable>
        ) : null}
        {showCloseButton ? (
          <Focusable onPress={onClose} style={styles.iconButton} accessibilityLabel="Fermer le lecteur">
            <Text style={styles.iconText}>✕</Text>
          </Focusable>
        ) : null}
      </LinearGradient>

      {/* Panneau ouvert : la barre du bas est masquée (le focus TV reste dans le panneau). */}
      <LinearGradient
        colors={BOTTOM_GRADIENT}
        style={[styles.bottomBar, picker === 'tracks' && styles.hidden]}
        pointerEvents="box-none"
      >
        {isLive ? (
          <LiveProgrammeBar programme={programme} />
        ) : hasTimeline ? (
          <PlayerProgressBar
            player={player}
            knownDuration={knownDuration}
            isTV={isTV}
            hasTVPreferredFocus={!picker && !playFocus}
            onScrubbingChange={onScrubbingChange}
            onActivity={onActivity}
            onTogglePlay={onTogglePlay}
          />
        ) : null}

        <View style={styles.controls}>
          {!isLive ? (
            <ControlButton
              label={`↺ -${QUICK_BACK_S}s`}
              accessibilityLabel={`Reculer de ${QUICK_BACK_S} secondes`}
              onPress={act(() => onSeek(-QUICK_BACK_S))}
            />
          ) : null}
          {onZap ? <ControlButton label="⏮ Chaîne préc." onPress={act(() => onZap(-1))} /> : null}
          <ControlButton
            ref={playRef}
            label={isPlaying ? '⏸ Pause' : '▶ Lecture'}
            onPress={act(onTogglePlay)}
            // Avec une barre de progression, c'est elle qui reçoit le focus (◀ / ▶ = seek, ▼ = boutons),
            // sauf overlay ouvert par OK / ⏯ : focus sur Lecture / Pause.
            hasTVPreferredFocus={!picker && (!hasTimeline || playFocus)}
            primary
          />
          {onZap ? <ControlButton label="Chaîne suiv. ⏭" onPress={act(() => onZap(1))} /> : null}
          {!isLive ? (
            <ControlButton
              label={`+${QUICK_FORWARD_S}s ↻`}
              accessibilityLabel={`Avancer de ${QUICK_FORWARD_S} secondes`}
              onPress={act(() => onSeek(QUICK_FORWARD_S))}
            />
          ) : null}
          {onOpenChannels ? <ControlButton label="☰ Chaînes" onPress={act(onOpenChannels)} /> : null}
          <ControlButton label="🎛️ Pistes & Qualité" onPress={act(() => onPicker('tracks'))} />
          <ControlButton
            label={`▭ ${RATIO_LABELS[ratio]}`}
            onPress={act(() => onPicker(picker === 'ratio' ? null : 'ratio'))}
          />
          {onOpenExternal ? (
            <ControlButton label="↗ Lecteur externe" onPress={act(onOpenExternal)} />
          ) : null}
        </View>

        {picker === 'ratio' ? (
          <View style={styles.picker}>
            {ratioOptions.map((o, index) => (
              <ControlButton
                key={o.key}
                label={`${o.selected ? '✓ ' : ''}${o.label}`}
                active={o.selected}
                hasTVPreferredFocus={index === 0}
                onPress={act(() => {
                  o.onSelect();
                  onPicker(null);
                })}
              />
            ))}
          </View>
        ) : null}
      </LinearGradient>

      {picker === 'tracks' ? (
        <TracksPanel player={player} isLive={isLive} isTV={isTV} onClose={() => onPicker(null)} onActivity={onActivity} />
      ) : null}
    </View>
  );
}

/**
 * TV, film / épisode, overlay masqué : ◀ / ▶ (et ⏪ / ⏩) reculent / avancent
 * immédiatement de 15 s, puis cumulent 30 s / 1 min en appuis répétés à moins
 * de 1,5 s, et affichent brièvement « +15s → 00:12:45 ». La position affichée
 * reste verrouillée 1,2 s sur la cible (`timeUpdate` ne l'écrase pas).
 */
function HiddenOverlaySeek({
  player,
  knownDuration,
  onPress,
}: {
  player: ExpoVideoPlayer;
  knownDuration: number;
  onPress: () => void;
}) {
  const time = useEvent(player, 'timeUpdate', {
    currentTime: player.currentTime,
    currentLiveTimestamp: null,
    currentOffsetFromLive: null,
    bufferedPosition: player.bufferedPosition,
  });
  const duration = effectiveDuration(player, knownDuration);
  const seeker = useTvSeekAccumulator(player, duration, time.currentTime);
  const [hud, setHud] = useState<{ id: number; dir: 1 | -1 } | null>(null);

  useEffect(() => {
    if (!hud) return;
    const timer = setTimeout(() => setHud(null), SEEK_HUD_MS);
    return () => clearTimeout(timer);
  }, [hud]);

  const seekByDelta = (dir: 1 | -1) => {
    if (seeker.press(dir)) setHud((h) => ({ id: (h?.id ?? 0) + 1, dir }));
  };

  // [◀ sentinelle] [zone centrale, focus verrouillé] [▶ sentinelle] : la touche déplace le
  // focus natif sur une sentinelle, qui saute puis rend le focus au centre.
  const centerRef = useRef<HostInstance>(null);
  const sentinels = useFocusSentinels(centerRef, seekByDelta);

  // En parallèle : touches reçues directement (anti-rebond 150 ms dans `press`, un seul saut).
  useTVEventHandler((event) => {
    if (Number(event.eventKeyAction) === 1) return;
    const dir =
      event.eventType === 'right' || event.eventType === 'fastForward'
        ? 1
        : event.eventType === 'left' || event.eventType === 'rewind'
          ? -1
          : 0;
    if (dir !== 0) seekByDelta(dir);
  });

  const showHud = hud !== null || seeker.target !== null;
  return (
    <>
      <View style={styles.focusZones}>
        <FocusSentinel onFocus={sentinels.onLeftFocus} />
        <Pressable
          ref={centerRef}
          focusable
          hasTVPreferredFocus
          style={styles.focusCenter}
          onBlur={sentinels.onTargetBlur}
          onPress={onPress}
          accessibilityLabel="Afficher les contrôles"
        />
        <FocusSentinel onFocus={sentinels.onRightFocus} />
      </View>
      {showHud ? (
        <SeekHud position={seeker.position} duration={duration} buffered={time.bufferedPosition} delta={seeker.delta} />
      ) : null}
    </>
  );
}

/**
 * TV, direct, overlay masqué : focus à 5 zones `[▲] / [◀] [centre] [▶] / [▼]`.
 * Chaque flèche déplace le focus natif sur une sentinelle, qui déclenche l'action
 * puis rend le focus au centre ; les touches reçues par `useTVEventHandler` font
 * de même (anti-rebond dans `onKey` : une seule action par appui).
 */
function HiddenOverlayLive({ onKey, onPress }: { onKey: (direction: FocusDirection) => void; onPress: () => void }) {
  const centerRef = useRef<HostInstance>(null);
  const sentinels = useDirectionalSentinels(centerRef, onKey);

  useTVEventHandler((event) => {
    if (Number(event.eventKeyAction) === 1) return;
    const type = event.eventType;
    if (type === 'up' || type === 'down' || type === 'left' || type === 'right') onKey(type);
  });

  return (
    <View style={styles.focusColumn}>
      <FocusSentinel horizontal onFocus={sentinels.onUpFocus} />
      <View style={styles.focusRow}>
        <FocusSentinel onFocus={sentinels.onLeftFocus} />
        <Pressable
          ref={centerRef}
          focusable
          hasTVPreferredFocus
          style={styles.focusCenter}
          onBlur={sentinels.onTargetBlur}
          onPress={onPress}
          accessibilityLabel="Afficher les contrôles"
        />
        <FocusSentinel onFocus={sentinels.onRightFocus} />
      </View>
      <FocusSentinel horizontal onFocus={sentinels.onDownFocus} />
    </View>
  );
}

/** Bandeau compact (2,5 s) après un changement de chaîne : logo, nom, catégorie, programme en cours. */
function ChannelOsd({
  channel,
  number,
  categoryName,
  programme,
  isTV,
}: {
  channel: CatalogItem;
  number: number;
  categoryName?: string;
  programme?: EpgProgramme;
  isTV: boolean;
}) {
  const meta = [categoryName, programme?.title].filter(Boolean).join(' · ');
  return (
    <View style={styles.osd} pointerEvents="none" accessibilityLiveRegion="polite">
      <ChannelLogo channel={channel} size={56} />
      <View style={styles.osdInfo}>
        <Text style={styles.osdName} numberOfLines={1}>
          {number > 0 ? <Text style={styles.osdNumber}>{number} </Text> : null}
          {channel.name}
        </Text>
        {meta ? (
          <Text style={styles.osdMeta} numberOfLines={1}>
            {meta}
          </Text>
        ) : null}
        {programme ? <EpgProgressBar programme={programme} height={3} /> : null}
      </View>
      <Text style={styles.osdHint}>{isTV ? '▲ / ▼\nChanger de chaîne' : '↑ / ↓\nGlisser pour zapper'}</Text>
    </View>
  );
}

function ChannelLogo({ channel, size }: { channel: CatalogItem; size: number }) {
  const box = { width: size, height: size, borderRadius: size / 5 };
  if (channel.logo) {
    return <Image source={{ uri: channel.logo }} style={[styles.logo, box]} contentFit="contain" recyclingKey={channel.id} />;
  }
  return (
    <View style={[styles.logo, styles.logoFallback, box]}>
      <Text style={styles.logoFallbackText}>{channel.name.trim().slice(0, 2).toUpperCase()}</Text>
    </View>
  );
}

/**
 * Mini-liste latérale « Chaînes de la catégorie », superposée à droite sans
 * couper l'image : ▲ / ▼ pour choisir, OK pour regarder, Retour pour fermer.
 */
function ChannelListPanel({
  channels,
  currentId,
  categoryName,
  isTV,
  onSelect,
  onClose,
}: {
  channels: readonly CatalogItem[];
  currentId: string;
  categoryName?: string;
  isTV: boolean;
  onSelect: (item: CatalogItem) => void;
  onClose: () => void;
}) {
  const currentIndex = findItemIndex(channels, currentId);
  return (
    <View style={styles.channelPanel}>
      <View style={styles.channelPanelHeader}>
        <View style={styles.channelPanelTitles}>
          <Text style={styles.channelPanelTitle}>Chaînes de la catégorie</Text>
          <Text style={styles.channelPanelSubtitle} numberOfLines={1}>
            {categoryName ? `${categoryName} · ` : ''}
            {channels.length} chaîne{channels.length > 1 ? 's' : ''}
          </Text>
        </View>
        {!isTV ? (
          <Focusable onPress={onClose} style={styles.iconButton} accessibilityLabel="Fermer la liste des chaînes">
            <Text style={styles.iconText}>✕</Text>
          </Focusable>
        ) : null}
      </View>
      <FlatList
        data={channels}
        keyExtractor={(c) => c.id}
        getItemLayout={(_, i) => ({ length: CHANNEL_ROW_HEIGHT, offset: CHANNEL_ROW_HEIGHT * i, index: i })}
        initialScrollIndex={Math.max(0, currentIndex - 2)}
        {...LIST_PERFORMANCE}
        renderItem={({ item, index }) => (
          <ChannelPanelRow item={item} number={index + 1} active={item.id === currentId} onSelect={onSelect} />
        )}
      />
      {isTV ? <Text style={styles.channelPanelHint}>▲ / ▼ choisir · OK regarder · Retour fermer</Text> : null}
    </View>
  );
}

const ChannelPanelRow = memo(function ChannelPanelRow({
  item,
  number,
  active,
  onSelect,
}: {
  item: CatalogItem;
  number: number;
  active: boolean;
  onSelect: (item: CatalogItem) => void;
}) {
  return (
    <Focusable
      onPress={() => onSelect(item)}
      hasTVPreferredFocus={active}
      focusScale={1.02}
      style={[styles.channelRow, active && styles.channelRowActive]}
      accessibilityLabel={`${number}, ${item.name}${active ? ', en cours' : ''}`}
    >
      <Text style={styles.channelNumber}>{number}</Text>
      <ChannelLogo channel={item} size={40} />
      <Text style={styles.channelName} numberOfLines={1}>
        {item.name}
      </Text>
      {active ? <Text style={styles.channelNow}>● En cours</Text> : null}
    </Focusable>
  );
});

/** Message discret (3 s) en haut de l'écran, au-dessus de l'overlay. */
function NoticeToast({ text }: { text: string }) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(false), 3500);
    return () => clearTimeout(timer);
  }, []);
  if (!visible) return null;
  return (
    <View style={styles.notice} pointerEvents="none" accessibilityLiveRegion="polite">
      <Text style={styles.noticeText}>{text}</Text>
    </View>
  );
}

function ControlButton({
  ref,
  label,
  onPress,
  disabled,
  active,
  primary,
  hasTVPreferredFocus,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  active?: boolean;
  /** Bouton principal (Lecture / Pause) mis en avant. */
  primary?: boolean;
  hasTVPreferredFocus?: boolean;
  accessibilityLabel?: string;
  ref?: Ref<HostInstance>;
}) {
  return (
    <Focusable
      ref={ref}
      onPress={onPress}
      disabled={disabled}
      hasTVPreferredFocus={hasTVPreferredFocus}
      accessibilityLabel={accessibilityLabel ?? label}
      style={[styles.pill, (active || primary) && styles.pillActive]}
    >
      <Text style={styles.pillText}>{label}</Text>
    </Focusable>
  );
}

// --- Gestes tactiles (mobile) ----------------------------------------------------

interface GestureOptions {
  width: number;
  height: number;
  player: ExpoVideoPlayer;
  enabled: boolean;
  onSingleTap: () => void;
  onDoubleTap: (side: 'left' | 'center' | 'right') => void;
  /** Direct : glissement vertical au centre = zapping (vers le haut = chaîne suivante). */
  onSwipeZap?: (direction: 1 | -1) => void;
  onHud: (message: string) => void;
}

/**
 * Tap = overlay ; double-tap gauche/droite = -10 s / +10 s, au centre = Lecture / Pause ;
 * glissement vertical : moitié gauche = luminosité, moitié droite = volume ;
 * en direct, glissement vertical au centre (40 % de la largeur) = zapping.
 */
function useMobileGestures(options: GestureOptions) {
  // Les callbacks changent à chaque rendu : on lit toujours la dernière version.
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const state = useRef({
    mode: null as 'volume' | 'brightness' | 'zap' | null,
    startValue: 0,
    lastTapAt: 0,
    lastTapSide: 'left' as 'left' | 'center' | 'right',
    singleTapTimer: null as ReturnType<typeof setTimeout> | null,
  });

  // Créé une seule fois (le recréer en plein geste casserait le suivi du doigt).
  // Les refs ne sont lues que dans les gestionnaires de gestes, jamais au rendu.
  // eslint-disable-next-line react-hooks/refs
  const [panResponder] = useState(() =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => optionsRef.current.enabled,
      onMoveShouldSetPanResponder: (_, g) => optionsRef.current.enabled && Math.abs(g.dy) > 8,
      onPanResponderGrant: () => {
        state.current.mode = null;
      },
      onPanResponderMove: (evt, g) => {
        const s = state.current;
        const { width, height, player, onHud, onSwipeZap } = optionsRef.current;
        if (!s.mode) {
          if (Math.abs(g.dy) < 12 || Math.abs(g.dy) < Math.abs(g.dx)) return;
          const startX = evt.nativeEvent.pageX - g.dx;
          const center = startX > width * 0.3 && startX < width * 0.7;
          s.mode = onSwipeZap && center ? 'zap' : startX < width / 2 ? 'brightness' : 'volume';
          s.startValue = s.mode === 'volume' ? player.volume : brightnessValue;
        }
        if (s.mode === 'zap') {
          if (Math.abs(g.dy) >= SWIPE_ZAP_MIN_DY) onHud(g.dy < 0 ? '▲ Chaîne suivante' : '▼ Chaîne précédente');
          return;
        }
        const value = Math.min(1, Math.max(0, s.startValue - g.dy / (height * 0.8)));
        if (s.mode === 'volume') {
          playerControls.setVolume(player, value);
          onHud(`🔊 Volume ${Math.round(value * 100)} %`);
        } else {
          brightnessValue = value;
          void Brightness.setBrightnessAsync(value).catch(() => undefined);
          onHud(`☀️ Luminosité ${Math.round(value * 100)} %`);
        }
      },
      onPanResponderRelease: (evt, g) => {
        const s = state.current;
        if (s.mode === 'zap') {
          s.mode = null;
          if (Math.abs(g.dy) >= SWIPE_ZAP_MIN_DY) optionsRef.current.onSwipeZap?.(g.dy < 0 ? 1 : -1);
          return;
        }
        if (s.mode || Math.abs(g.dx) > 10 || Math.abs(g.dy) > 10) {
          s.mode = null;
          return;
        }
        const { width, onDoubleTap } = optionsRef.current;
        // Tiers gauche / centre / droit : le double-tap central bascule Lecture / Pause.
        const x = evt.nativeEvent.pageX;
        const side = x < width / 3 ? 'left' : x > (width * 2) / 3 ? 'right' : 'center';
        const now = Date.now();
        if (now - s.lastTapAt < DOUBLE_TAP_MS && side === s.lastTapSide) {
          if (s.singleTapTimer) clearTimeout(s.singleTapTimer);
          s.singleTapTimer = null;
          s.lastTapAt = 0;
          onDoubleTap(side);
          return;
        }
        s.lastTapAt = now;
        s.lastTapSide = side;
        // Attendre un éventuel second tap avant de basculer l'overlay.
        s.singleTapTimer = setTimeout(() => {
          s.singleTapTimer = null;
          optionsRef.current.onSingleTap();
        }, DOUBLE_TAP_MS);
      },
    }),
  );

  useEffect(() => {
    void Brightness.getBrightnessAsync()
      .then((b) => {
        brightnessValue = b;
      })
      .catch(() => undefined);
    const s = state.current;
    return () => {
      if (s.singleTapTimer) clearTimeout(s.singleTapTimer);
    };
  }, []);

  return panResponder;
}

/** Luminosité courante de la fenêtre (partagée entre ouvertures du lecteur). */
let brightnessValue = 0.5;

const styles = StyleSheet.create({
  /** TV, overlay masqué : [◀ sentinelle] [centre] [▶ sentinelle] sur tout l'écran. */
  focusZones: {
    ...FILL,
    flexDirection: 'row',
  },
  focusCenter: {
    flex: 1,
  },
  /** TV, direct, overlay masqué : [▲] / [◀] [centre] [▶] / [▼]. */
  focusColumn: {
    ...FILL,
  },
  focusRow: {
    flex: 1,
    flexDirection: 'row',
  },
  preview: {
    backgroundColor: '#000',
    overflow: 'hidden',
    aspectRatio: 16 / 9,
    borderRadius: 12,
  },
  fullscreen: {
    flex: 1,
    backgroundColor: '#000',
  },
  videoLayer: {
    ...FILL,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ratio169: {
    width: '100%',
    aspectRatio: 16 / 9,
  },
  statusLayer: {
    ...FILL,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    padding: 12,
  },
  statusActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 12,
  },
  errorText: {
    color: colors.text,
    backgroundColor: 'rgba(0,0,0,0.6)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    textAlign: 'center',
  },
  toast: {
    position: 'absolute',
    alignSelf: 'center',
    top: '42%',
    backgroundColor: 'rgba(0,0,0,0.7)',
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 12,
  },
  notice: {
    position: 'absolute',
    top: 96,
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.75)',
    borderWidth: 1,
    borderColor: 'rgba(167,139,250,0.55)',
  },
  noticeText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  toastText: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
  },
  overlayLayer: {
    ...FILL,
  },
  overlay: {
    ...FILL,
    justifyContent: 'space-between',
  },
  /** Dégradé sombre du haut : lisible sans masquer l'image. */
  topBar: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 16,
    paddingHorizontal: 32,
    paddingTop: 24,
    paddingBottom: 56,
  },
  titleBlock: {
    flex: 1,
    gap: 4,
  },
  badges: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 2,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: 'rgba(255,255,255,0.18)',
  },
  liveBadge: {
    backgroundColor: colors.danger,
  },
  badgeText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  title: {
    color: colors.text,
    fontSize: 22,
    fontWeight: '800',
    textShadowColor: 'rgba(0,0,0,0.6)',
    textShadowRadius: 6,
  },
  subtitle: {
    color: 'rgba(255,255,255,0.8)',
    fontSize: 16,
    fontWeight: '600',
  },
  /** Dégradé sombre du bas : progression et boutons. */
  bottomBar: {
    gap: 14,
    paddingHorizontal: 32,
    paddingTop: 64,
    paddingBottom: 28,
  },
  hidden: {
    display: 'none',
  },
  osd: {
    position: 'absolute',
    left: 48,
    right: 48,
    bottom: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 16,
    backgroundColor: 'rgba(8,10,18,0.82)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  osdInfo: {
    flex: 1,
    gap: 4,
  },
  osdName: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
  },
  osdNumber: {
    color: colors.focus,
    fontVariant: ['tabular-nums'],
  },
  osdMeta: {
    color: 'rgba(255,255,255,0.75)',
    fontSize: 14,
    fontWeight: '600',
  },
  osdHint: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'center',
  },
  logo: {
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  logoFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoFallbackText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '800',
  },
  /** Mini-liste latérale des chaînes, à droite, l'image reste visible à gauche. */
  channelPanel: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    width: 380,
    maxWidth: '60%',
    paddingTop: 20,
    paddingBottom: 12,
    backgroundColor: 'rgba(8,10,18,0.84)',
    borderLeftWidth: 1,
    borderLeftColor: 'rgba(255,255,255,0.1)',
  },
  channelPanelHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  channelPanelTitles: {
    flex: 1,
    gap: 2,
  },
  channelPanelTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '800',
  },
  channelPanelSubtitle: {
    color: colors.textMuted,
    fontSize: 13,
  },
  channelPanelHint: {
    color: colors.textMuted,
    fontSize: 12,
    textAlign: 'center',
    paddingTop: 8,
  },
  channelRow: {
    height: CHANNEL_ROW_HEIGHT - 6,
    marginVertical: 3,
    marginHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 10,
    borderRadius: 10,
  },
  channelRowActive: {
    backgroundColor: 'rgba(79,70,229,0.45)',
  },
  channelNumber: {
    width: 32,
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    textAlign: 'right',
  },
  channelName: {
    flex: 1,
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
  },
  channelNow: {
    color: colors.danger,
    fontSize: 11,
    fontWeight: '800',
  },
  controls: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  picker: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    paddingTop: 4,
  },
  pill: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.15)',
  },
  pillActive: {
    backgroundColor: colors.primary,
  },
  pillPrimary: {
    backgroundColor: colors.primary,
  },
  pillText: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
  },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconText: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '800',
  },
});
