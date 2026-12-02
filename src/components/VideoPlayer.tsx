import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  PanResponder,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  useTVEventHandler,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useEvent } from 'expo';
import * as Brightness from 'expo-brightness';
import * as ScreenOrientation from 'expo-screen-orientation';
import {
  VideoView,
  type AudioTrack,
  type SubtitleTrack,
  type VideoPlayer as ExpoVideoPlayer,
} from 'expo-video';

import { Focusable } from './Focusable';
import { EpgProgressBar, formatRange } from './epg/EpgViews';
import { useDeviceType } from '@/hooks/useDeviceType';
import { LIVE_FORMAT_LABELS } from '@/services/playback';
import { updateDeviceSettings, useDeviceSettings, type LiveFormatPreference } from '@/storage/deviceSettings';
import { colors } from '@/theme';
import type { EpgProgramme } from '@/types/models';

const OVERLAY_TIMEOUT_MS = 4000;
const SEEK_STEP_S = 10;
const DOUBLE_TAP_MS = 280;

/** Plein écran : couvre tout le parent (absoluteFillObject n'existe plus en RN 0.88). */
const FILL = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } as const;

/**
 * Le lecteur natif se pilote par affectation de propriétés. Ces helpers isolent
 * ces mutations, toujours déclenchées par une action utilisateur (jamais au rendu).
 */
const playerControls = {
  setAudioTrack: (p: ExpoVideoPlayer, track: AudioTrack) => {
    p.audioTrack = track;
  },
  setSubtitleTrack: (p: ExpoVideoPlayer, track: SubtitleTrack | null) => {
    p.subtitleTrack = track;
  },
  setVolume: (p: ExpoVideoPlayer, volume: number) => {
    p.volume = volume;
  },
};

export type AspectRatioMode = 'fit' | 'fill' | '16:9';
const RATIO_LABELS: Record<AspectRatioMode, string> = { fit: 'Ajuster', fill: 'Remplir', '16:9': '16:9' };

export interface VideoPlayerProps {
  player: ExpoVideoPlayer;
  title: string;
  /** Programme en cours (live) : titre, horaires et progression dans l'overlay. */
  programme?: EpgProgramme;
  isLive: boolean;
  fullscreen: boolean;
  onRequestFullscreen?: () => void;
  onExitFullscreen?: () => void;
  /** Zapping (live, plein écran) : -1 = chaîne précédente, 1 = suivante. */
  onZap?: (direction: 1 | -1) => void;
  onRetry?: () => void;
  /** Ouvre le flux courant dans un lecteur externe (VLC, MX Player…). */
  onOpenExternal?: () => void;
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
        <PlayerStatus player={player} onRetry={props.onRetry} compact />
      </Pressable>

      <Modal
        visible={fullscreen}
        animationType="fade"
        onRequestClose={() => onExitFullscreen?.()}
        statusBarTranslucent
        navigationBarTranslucent
        supportedOrientations={['landscape', 'landscape-left', 'landscape-right', 'portrait']}
      >
        {fullscreen ? <FullscreenPlayer {...props} /> : null}
      </Modal>
    </>
  );
}

// --- Indicateurs de chargement / erreur ------------------------------------------

function PlayerStatus({
  player,
  onRetry,
  compact,
}: {
  player: ExpoVideoPlayer;
  onRetry?: () => void;
  compact?: boolean;
}) {
  const { status, error } = useEvent(player, 'statusChange', { status: player.status, error: undefined });
  if (status === 'loading') {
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

type Picker = 'audio' | 'subtitles' | 'ratio' | 'format' | null;

function FullscreenPlayer({
  player,
  title,
  programme,
  isLive,
  onExitFullscreen,
  onZap,
  onRetry,
  onOpenExternal,
}: VideoPlayerProps) {
  const { isTV } = useDeviceType();
  const { width, height } = useWindowDimensions();
  const [overlayVisible, setOverlayVisible] = useState(true);
  const [activity, setActivity] = useState(0); // incrémenté à chaque interaction
  const [picker, setPicker] = useState<Picker>(null);
  const [ratio, setRatio] = useState<AspectRatioMode>('fit');
  const [toast, setToast] = useState<string | null>(null);

  const { isPlaying } = useEvent(player, 'playingChange', { isPlaying: player.playing });

  const showOverlay = () => {
    setOverlayVisible(true);
    setActivity((a) => a + 1);
  };
  const flash = (message: string) => setToast(message);

  // Masquage automatique après 4 s d'inactivité (sauf menu ouvert).
  useEffect(() => {
    if (!overlayVisible || picker) return;
    const timer = setTimeout(() => setOverlayVisible(false), OVERLAY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [overlayVisible, picker, activity]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 1200);
    return () => clearTimeout(timer);
  }, [toast]);

  // Mobile : paysage forcé pendant la lecture plein écran.
  useEffect(() => {
    if (isTV) return;
    void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => undefined);
    return () => {
      void ScreenOrientation.unlockAsync().catch(() => undefined);
      void Brightness.restoreSystemBrightnessAsync().catch(() => undefined);
    };
  }, [isTV]);

  const togglePlay = () => {
    if (player.playing) player.pause();
    else player.play();
  };

  const seek = (seconds: number) => {
    if (isLive) return;
    player.seekBy(seconds);
    flash(seconds > 0 ? `⏩ +${seconds} s` : `⏪ ${seconds} s`);
  };

  const zap = (direction: 1 | -1) => {
    if (!isLive || !onZap) return;
    onZap(direction);
    showOverlay(); // affiche le nom de la nouvelle chaîne
  };

  // Télécommande Android TV (événements d'appui uniquement, pas de relâchement).
  useTVEventHandler((event) => {
    // 0 = appui, 1 = relâchement (typé string côté TS, entier côté natif).
    if (Number(event.eventKeyAction) === 1) return;
    switch (event.eventType) {
      case 'playPause':
      case 'play':
      case 'pause':
        togglePlay();
        showOverlay();
        return;
      case 'channelUp':
      case 'next':
        zap(1);
        return;
      case 'channelDown':
      case 'previous':
        zap(-1);
        return;
      case 'fastForward':
        seek(SEEK_STEP_S);
        return;
      case 'rewind':
        seek(-SEEK_STEP_S);
        return;
    }
    if (overlayVisible) {
      // Les flèches naviguent dans l'overlay : on prolonge juste son affichage.
      setActivity((a) => a + 1);
      return;
    }
    switch (event.eventType) {
      case 'select':
        showOverlay();
        return;
      case 'up':
        zap(-1);
        return;
      case 'down':
        zap(1);
        return;
      case 'left':
        seek(-SEEK_STEP_S);
        return;
      case 'right':
        seek(SEEK_STEP_S);
        return;
    }
  });

  const gestures = useMobileGestures({
    width,
    height,
    player,
    enabled: !isTV,
    onSingleTap: () => (overlayVisible ? setOverlayVisible(false) : showOverlay()),
    onDoubleTap: (side) => seek(side === 'left' ? -SEEK_STEP_S : SEEK_STEP_S),
    onHud: flash,
  });

  const videoStyle =
    ratio === '16:9' ? [styles.ratio169, { maxHeight: height, maxWidth: (height * 16) / 9 }] : StyleSheet.absoluteFill;

  return (
    <View style={styles.fullscreen}>
      <StatusBar hidden />
      <View style={styles.videoLayer}>
        <VideoView
          player={player}
          style={videoStyle}
          nativeControls={false}
          contentFit={ratio === 'fit' ? 'contain' : ratio === 'fill' ? 'cover' : 'fill'}
        />
      </View>

      {/* Surface d'interaction : gestes tactiles, ou cible de focus TV quand l'overlay est masqué. */}
      {isTV ? (
        <Focusable
          style={StyleSheet.absoluteFill}
          focusable={!overlayVisible}
          hasTVPreferredFocus={!overlayVisible}
          focusScale={1}
          focusedStyle={styles.noFocusRing}
          onPress={showOverlay}
          accessibilityLabel="Afficher les contrôles"
        >
          <View />
        </Focusable>
      ) : (
        <View style={StyleSheet.absoluteFill} {...gestures.panHandlers} />
      )}

      <PlayerStatus player={player} onRetry={onRetry} />

      {toast ? (
        <View style={styles.toast} pointerEvents="none">
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      ) : null}

      {overlayVisible ? (
        <PlayerOverlay
          player={player}
          title={title}
          programme={programme}
          isLive={isLive}
          isPlaying={isPlaying}
          picker={picker}
          ratio={ratio}
          onActivity={() => setActivity((a) => a + 1)}
          onTogglePlay={togglePlay}
          onSeek={seek}
          onPicker={setPicker}
          onRatio={setRatio}
          onClose={() => onExitFullscreen?.()}
          onOpenExternal={onOpenExternal}
          showCloseButton={!isTV}
        />
      ) : null}
    </View>
  );
}

// --- Overlay de contrôles --------------------------------------------------------

interface OverlayProps {
  player: ExpoVideoPlayer;
  title: string;
  programme?: EpgProgramme;
  isLive: boolean;
  isPlaying: boolean;
  picker: Picker;
  ratio: AspectRatioMode;
  showCloseButton: boolean;
  onActivity: () => void;
  onTogglePlay: () => void;
  onSeek: (seconds: number) => void;
  onPicker: (picker: Picker) => void;
  onRatio: (ratio: AspectRatioMode) => void;
  onClose: () => void;
  onOpenExternal?: () => void;
}

function PlayerOverlay({
  player,
  title,
  programme,
  isLive,
  isPlaying,
  picker,
  ratio,
  showCloseButton,
  onActivity,
  onTogglePlay,
  onSeek,
  onPicker,
  onRatio,
  onClose,
  onOpenExternal,
}: OverlayProps) {
  const settings = useDeviceSettings();
  const { availableAudioTracks } = useEvent(player, 'availableAudioTracksChange', {
    availableAudioTracks: player.availableAudioTracks,
  });
  const { audioTrack } = useEvent(player, 'audioTrackChange', { audioTrack: player.audioTrack });
  const { availableSubtitleTracks } = useEvent(player, 'availableSubtitleTracksChange', {
    availableSubtitleTracks: player.availableSubtitleTracks,
  });
  const { subtitleTrack } = useEvent(player, 'subtitleTrackChange', { subtitleTrack: player.subtitleTrack });
  const time = useEvent(player, 'timeUpdate', {
    currentTime: player.currentTime,
    currentLiveTimestamp: null,
    currentOffsetFromLive: null,
    bufferedPosition: player.bufferedPosition,
  });

  const act = (fn: () => void) => () => {
    onActivity();
    fn();
  };

  const trackLabel = (t: { label?: string; language?: string; name?: string }) =>
    t.label || t.name || t.language?.toUpperCase() || 'Piste';

  const options: { key: string; label: string; selected: boolean; onSelect: () => void }[] =
    picker === 'audio'
      ? availableAudioTracks.map((t, i) => ({
          key: `a${i}`,
          label: trackLabel(t),
          selected: audioTrack?.label === t.label && audioTrack?.language === t.language,
          onSelect: () => playerControls.setAudioTrack(player, t),
        }))
      : picker === 'subtitles'
        ? [
            { key: 'off', label: 'Désactivés', selected: !subtitleTrack, onSelect: () => playerControls.setSubtitleTrack(player, null) },
            ...availableSubtitleTracks.map((t, i) => ({
              key: `s${i}`,
              label: trackLabel(t),
              selected: subtitleTrack?.label === t.label && subtitleTrack?.language === t.language,
              onSelect: () => playerControls.setSubtitleTrack(player, t),
            })),
          ]
        : picker === 'ratio'
          ? (Object.keys(RATIO_LABELS) as AspectRatioMode[]).map((r) => ({
              key: r,
              label: RATIO_LABELS[r],
              selected: ratio === r,
              onSelect: () => onRatio(r),
            }))
          : picker === 'format'
            ? // Format live : changer de format recharge le flux (URL recalculée).
              (Object.keys(LIVE_FORMAT_LABELS) as LiveFormatPreference[]).map((f) => ({
                key: f,
                label: LIVE_FORMAT_LABELS[f],
                selected: settings.liveFormat === f,
                onSelect: () => void updateDeviceSettings({ liveFormat: f }),
              }))
            : [];

  const duration = player.duration;

  return (
    <View style={styles.overlay} pointerEvents="box-none">
      <View style={styles.topBar} pointerEvents="box-none">
        <View style={styles.titleBlock}>
          <Text style={styles.title} numberOfLines={1}>
            {isLive ? '🔴 ' : ''}
            {title}
          </Text>
          {programme ? (
            <Text style={styles.subtitle} numberOfLines={1}>
              {formatRange(programme)} · {programme.title}
            </Text>
          ) : null}
        </View>
        {showCloseButton ? (
          <Focusable onPress={onClose} style={styles.iconButton} accessibilityLabel="Fermer le lecteur">
            <Text style={styles.iconText}>✕</Text>
          </Focusable>
        ) : null}
      </View>

      <View style={styles.bottomBar}>
        {isLive && programme ? <EpgProgressBar programme={programme} height={5} /> : null}
        {!isLive && duration > 0 ? (
          <View style={styles.timeline}>
            <Text style={styles.time}>{formatClock(time.currentTime)}</Text>
            <View style={styles.timelineTrack}>
              <View style={[styles.timelineFill, { width: `${Math.min(100, (time.currentTime / duration) * 100)}%` }]} />
            </View>
            <Text style={styles.time}>{formatClock(duration)}</Text>
          </View>
        ) : null}

        <View style={styles.controls}>
          {!isLive ? (
            <ControlButton label="⏪ 10 s" onPress={act(() => onSeek(-SEEK_STEP_S))} />
          ) : null}
          <ControlButton
            label={isPlaying ? '⏸ Pause' : '▶ Lecture'}
            onPress={act(onTogglePlay)}
            hasTVPreferredFocus={!picker}
          />
          {!isLive ? <ControlButton label="10 s ⏩" onPress={act(() => onSeek(SEEK_STEP_S))} /> : null}
          <ControlButton
            label={`🔊 Audio${availableAudioTracks.length > 1 ? ` (${availableAudioTracks.length})` : ''}`}
            onPress={act(() => onPicker(picker === 'audio' ? null : 'audio'))}
            disabled={availableAudioTracks.length === 0}
          />
          <ControlButton
            label="💬 Sous-titres"
            onPress={act(() => onPicker(picker === 'subtitles' ? null : 'subtitles'))}
            disabled={availableSubtitleTracks.length === 0}
          />
          <ControlButton
            label={`▭ ${RATIO_LABELS[ratio]}`}
            onPress={act(() => onPicker(picker === 'ratio' ? null : 'ratio'))}
          />
          {isLive ? (
            <ControlButton
              label={`📡 ${settings.liveFormat === 'auto' ? 'Format auto' : LIVE_FORMAT_LABELS[settings.liveFormat]}`}
              onPress={act(() => onPicker(picker === 'format' ? null : 'format'))}
            />
          ) : null}
          {onOpenExternal ? (
            <ControlButton label="↗ Lecteur externe" onPress={act(onOpenExternal)} />
          ) : null}
        </View>

        {picker ? (
          <View style={styles.picker}>
            {options.map((o, index) => (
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
      </View>
    </View>
  );
}

function ControlButton({
  label,
  onPress,
  disabled,
  active,
  hasTVPreferredFocus,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  active?: boolean;
  hasTVPreferredFocus?: boolean;
}) {
  return (
    <Focusable
      onPress={onPress}
      disabled={disabled}
      hasTVPreferredFocus={hasTVPreferredFocus}
      accessibilityLabel={label}
      style={[styles.pill, active && styles.pillActive]}
    >
      <Text style={styles.pillText}>{label}</Text>
    </Focusable>
  );
}

function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

// --- Gestes tactiles (mobile) ----------------------------------------------------

interface GestureOptions {
  width: number;
  height: number;
  player: ExpoVideoPlayer;
  enabled: boolean;
  onSingleTap: () => void;
  onDoubleTap: (side: 'left' | 'right') => void;
  onHud: (message: string) => void;
}

/**
 * Tap = overlay ; double-tap gauche/droite = -10 s / +10 s ;
 * glissement vertical : moitié gauche = luminosité, moitié droite = volume.
 */
function useMobileGestures(options: GestureOptions) {
  // Les callbacks changent à chaque rendu : on lit toujours la dernière version.
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const state = useRef({
    mode: null as 'volume' | 'brightness' | null,
    startValue: 0,
    lastTapAt: 0,
    lastTapSide: 'left' as 'left' | 'right',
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
        const { width, height, player, onHud } = optionsRef.current;
        if (!s.mode) {
          if (Math.abs(g.dy) < 12 || Math.abs(g.dy) < Math.abs(g.dx)) return;
          s.mode = evt.nativeEvent.pageX - g.dx < width / 2 ? 'brightness' : 'volume';
          s.startValue = s.mode === 'volume' ? player.volume : brightnessValue;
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
        if (s.mode || Math.abs(g.dx) > 10 || Math.abs(g.dy) > 10) {
          s.mode = null;
          return;
        }
        const { width, onDoubleTap } = optionsRef.current;
        const side = evt.nativeEvent.pageX < width / 2 ? 'left' : 'right';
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
  noFocusRing: {
    borderColor: 'transparent',
    shadowOpacity: 0,
    elevation: 0,
  },
  statusLayer: {
    ...FILL,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    padding: 12,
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
  toastText: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
  },
  overlay: {
    ...FILL,
    justifyContent: 'space-between',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    paddingHorizontal: 32,
    paddingTop: 24,
    paddingBottom: 32,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  titleBlock: {
    flex: 1,
    gap: 4,
  },
  title: {
    color: colors.text,
    fontSize: 22,
    fontWeight: '800',
  },
  subtitle: {
    color: colors.textMuted,
    fontSize: 16,
  },
  bottomBar: {
    gap: 14,
    paddingHorizontal: 32,
    paddingTop: 24,
    paddingBottom: 28,
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  timeline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  timelineTrack: {
    flex: 1,
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.2)',
    overflow: 'hidden',
  },
  timelineFill: {
    height: '100%',
    backgroundColor: colors.focus,
  },
  time: {
    color: colors.text,
    fontSize: 14,
    fontVariant: ['tabular-nums'],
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
