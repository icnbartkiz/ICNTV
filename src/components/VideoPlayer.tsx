import { useEffect, useRef, useState, type RefObject } from 'react';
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
  type HostInstance,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useEvent } from 'expo';
import * as Brightness from 'expo-brightness';
import * as ScreenOrientation from 'expo-screen-orientation';
import { VideoView, type VideoPlayer as ExpoVideoPlayer } from 'expo-video';

import { Focusable } from './Focusable';
import { EpgProgressBar, formatRange } from './epg/EpgViews';
import { SeekBar, SeekHud, useTvSeekAccumulator } from './player/SeekBar';
import { TracksPanel } from './player/TracksPanel';
import { FocusSentinel, useFocusSentinels } from './player/tvFocus';
import { effectiveDuration, formatClock, playerControls } from './player/playerControls';
import { useDeviceType } from '@/hooks/useDeviceType';
import { onCastCommand, onCastIncoming } from '@/services/cast/castService';
import type { PlayerNotice } from '@/hooks/useStreamPlayer';
import { colors } from '@/theme';
import type { EpgProgramme } from '@/types/models';

const OVERLAY_TIMEOUT_MS = 4000;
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
        <PlayerStatus player={player} onRetry={props.onRetry} compact />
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

/** `tracks` = panneau « Pistes & Qualité » ; `ratio` = choix du cadrage. */
type Picker = 'tracks' | 'ratio' | null;

function FullscreenPlayer({
  player,
  title,
  programme,
  isLive,
  onExitFullscreen,
  onZap,
  onRetry,
  onOpenExternal,
  onCast,
  notice,
  knownDuration = 0,
  backRef,
}: VideoPlayerProps & { backRef: RefObject<(() => boolean) | null> }) {
  const { isTV } = useDeviceType();
  const { width, height } = useWindowDimensions();
  const [overlayVisible, setOverlayVisible] = useState(true);
  const [activity, setActivity] = useState(0); // incrémenté à chaque interaction
  const [picker, setPicker] = useState<Picker>(null);
  const [ratio, setRatio] = useState<AspectRatioMode>('fit');
  const [toast, setToast] = useState<string | null>(null);
  const [scrubbing, setScrubbing] = useState(false);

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

  const showOverlay = () => {
    setOverlayVisible(true);
    setActivity((a) => a + 1);
  };
  const flash = (message: string) => setToast(message);

  // Masquage automatique après 4 s d'inactivité (sauf menu ouvert ou déplacement dans la barre).
  useEffect(() => {
    if (!overlayVisible || picker || scrubbing) return;
    const timer = setTimeout(() => setOverlayVisible(false), OVERLAY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [overlayVisible, picker, scrubbing, activity]);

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
    playerControls.seekTo(player, player.currentTime + seconds, knownDuration);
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
      case 'rewind':
        // TV : overlay masqué → HiddenOverlaySeek ; barre focalisée → TvSeekBar (saut cumulé, HUD).
        if (isTV && !isLive) {
          if (overlayVisible) setActivity((a) => a + 1);
          return;
        }
        seek(event.eventType === 'fastForward' ? QUICK_FORWARD_S : -QUICK_BACK_S);
        return;
    }
    if (overlayVisible) {
      // Les flèches naviguent dans l'overlay (◀ / ▶ sur la barre = seek) : on prolonge son affichage.
      setActivity((a) => a + 1);
      return;
    }
    // Overlay masqué : ◀ / ▶ = seek (HiddenOverlaySeek), ▲ / ▼ = zapping.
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
          // Jamais de focus D-Pad sur la vidéo : il reste sur les zones de contrôle.
          focusable={false}
          style={videoStyle}
          nativeControls={false}
          contentFit={ratio === 'fit' ? 'contain' : ratio === 'fill' ? 'cover' : 'fill'}
        />
      </View>

      {/* Surface d'interaction : gestes tactiles, ou focus TV à 3 zones quand l'overlay est masqué. */}
      {isTV ? (
        !overlayVisible ? (
          <HiddenOverlaySeek player={player} knownDuration={knownDuration} canSeek={!isLive} onPress={showOverlay} />
        ) : null
      ) : (
        <View style={StyleSheet.absoluteFill} {...gestures.panHandlers} />
      )}

      <PlayerStatus player={player} onRetry={onRetry} />

      {notice ? <NoticeToast key={notice.id} text={notice.text} /> : null}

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
          isTV={isTV}
          picker={picker}
          ratio={ratio}
          onActivity={() => setActivity((a) => a + 1)}
          onScrubbingChange={setScrubbing}
          onTogglePlay={togglePlay}
          onSeek={seek}
          onPicker={setPicker}
          onRatio={setRatio}
          onClose={() => onExitFullscreen?.()}
          onOpenExternal={onOpenExternal}
          onCast={isTV ? undefined : onCast}
          showCloseButton={!isTV}
          knownDuration={knownDuration}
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
  isTV: boolean;
  picker: Picker;
  ratio: AspectRatioMode;
  showCloseButton: boolean;
  knownDuration: number;
  onActivity: () => void;
  onScrubbingChange: (active: boolean) => void;
  onTogglePlay: () => void;
  onSeek: (seconds: number) => void;
  onPicker: (picker: Picker) => void;
  onRatio: (ratio: AspectRatioMode) => void;
  onClose: () => void;
  onOpenExternal?: () => void;
  onCast?: () => void;
}

function PlayerOverlay({
  player,
  title,
  programme,
  isLive,
  isPlaying,
  isTV,
  picker,
  ratio,
  showCloseButton,
  knownDuration,
  onActivity,
  onScrubbingChange,
  onTogglePlay,
  onSeek,
  onPicker,
  onRatio,
  onClose,
  onOpenExternal,
  onCast,
}: OverlayProps) {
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

  const ratioOptions = (Object.keys(RATIO_LABELS) as AspectRatioMode[]).map((r) => ({
    key: r,
    label: RATIO_LABELS[r],
    selected: ratio === r,
    onSelect: () => onRatio(r),
  }));

  // Durée du flux, sinon durée catalogue / TMDB : la barre reste utilisable.
  const duration = effectiveDuration(player, knownDuration);
  const hasTimeline = !isLive && duration > 0;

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
      </View>

      {/* Panneau ouvert : la barre du bas est masquée (le focus TV reste dans le panneau). */}
      <View style={[styles.bottomBar, picker === 'tracks' && styles.hidden]}>
        {isLive && programme ? <EpgProgressBar programme={programme} height={5} /> : null}
        {hasTimeline ? (
          <View style={styles.timeline}>
            <Text style={styles.time}>{formatClock(time.currentTime)}</Text>
            <SeekBar
              player={player}
              currentTime={time.currentTime}
              duration={duration}
              bufferedPosition={time.bufferedPosition}
              isTV={isTV}
              hasTVPreferredFocus={!picker}
              onScrubbingChange={onScrubbingChange}
              onActivity={onActivity}
            />
            <Text style={styles.time}>{formatClock(duration)}</Text>
          </View>
        ) : null}

        <View style={styles.controls}>
          {!isLive ? (
            <ControlButton
              label={`↺ -${QUICK_BACK_S}s`}
              accessibilityLabel={`Reculer de ${QUICK_BACK_S} secondes`}
              onPress={act(() => onSeek(-QUICK_BACK_S))}
            />
          ) : null}
          <ControlButton
            label={isPlaying ? '⏸ Pause' : '▶ Lecture'}
            onPress={act(onTogglePlay)}
            // Avec une barre de progression, c'est elle qui reçoit le focus (◀ / ▶ = seek, ▼ = boutons).
            hasTVPreferredFocus={!picker && !hasTimeline}
            primary
          />
          {!isLive ? (
            <ControlButton
              label={`+${QUICK_FORWARD_S}s ↻`}
              accessibilityLabel={`Avancer de ${QUICK_FORWARD_S} secondes`}
              onPress={act(() => onSeek(QUICK_FORWARD_S))}
            />
          ) : null}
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
      </View>

      {picker === 'tracks' ? (
        <TracksPanel player={player} isLive={isLive} isTV={isTV} onClose={() => onPicker(null)} onActivity={onActivity} />
      ) : null}
    </View>
  );
}

/**
 * TV, overlay masqué : ◀ / ▶ (et ⏪ / ⏩) reculent / avancent immédiatement de
 * 15 s, puis cumulent 30 s / 1 min en appuis répétés à moins de 1,5 s, et
 * affichent brièvement « +15s → 00:12:45 ». La position affichée reste
 * verrouillée 1,2 s sur la cible (`timeUpdate` ne l'écrase pas).
 */
function HiddenOverlaySeek({
  player,
  knownDuration,
  canSeek,
  onPress,
}: {
  player: ExpoVideoPlayer;
  knownDuration: number;
  /** Direct : pas de seek, ◀ / ▶ sans effet (▲ / ▼ zappent). */
  canSeek: boolean;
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
    if (canSeek && seeker.press(dir)) setHud((h) => ({ id: (h?.id ?? 0) + 1, dir }));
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

  const showHud = canSeek && (hud !== null || seeker.target !== null);
  return (
    <>
      <View style={styles.focusZones}>
        {canSeek ? <FocusSentinel onFocus={sentinels.onLeftFocus} /> : null}
        <Pressable
          ref={centerRef}
          focusable
          hasTVPreferredFocus
          style={styles.focusCenter}
          onBlur={sentinels.onTargetBlur}
          onPress={onPress}
          accessibilityLabel="Afficher les contrôles"
        />
        {canSeek ? <FocusSentinel onFocus={sentinels.onRightFocus} /> : null}
      </View>
      {showHud ? (
        <SeekHud position={seeker.position} duration={duration} buffered={time.bufferedPosition} delta={seeker.delta} />
      ) : null}
    </>
  );
}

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
}) {
  return (
    <Focusable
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
  /** TV, overlay masqué : [◀ sentinelle] [centre] [▶ sentinelle] sur tout l'écran. */
  focusZones: {
    ...FILL,
    flexDirection: 'row',
  },
  focusCenter: {
    flex: 1,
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
  hidden: {
    display: 'none',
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
