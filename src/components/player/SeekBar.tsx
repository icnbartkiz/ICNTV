import { useEffect, useRef, useState } from 'react';
import {
  PanResponder,
  StyleSheet,
  Text,
  useTVEventHandler,
  View,
  type GestureResponderEvent,
  type HostInstance,
  type LayoutChangeEvent,
} from 'react-native';
import type { VideoPlayer } from 'expo-video';

import { Focusable } from '../Focusable';
import { FocusSentinel, useFocusSentinels } from './tvFocus';
import { formatClock, formatTimecode, playerControls } from './playerControls';
import { colors } from '@/theme';

/**
 * Après un saut, la position affichée reste verrouillée sur la cible au moins ce
 * temps (`timeUpdate` n'écrase pas la nouvelle position)…
 */
const SEEK_LOCK_MS = 1200;
/** … et au plus celui-ci, tant que le lecteur ne l'a pas rejointe. */
const SEEK_HOLD_MAX_MS = 3000;
/** TV : délai sans appui avant d'appliquer le saut cumulé d'une rafale. */
const TV_COMMIT_DELAY_MS = 500;
/** TV : deux appuis plus rapprochés = appui répété / maintenu (cumul +15 s → +30 s → +60 s). */
const TV_REPEAT_GAP_MS = 1500;
/**
 * TV : anti-rebond. Un même appui arrive à la fois par `useTVEventHandler` et par
 * la sentinelle de focus : un seul saut. Limite aussi la cadence en appui maintenu.
 */
const TV_DEBOUNCE_MS = 150;
/** TV : la barre a perdu le focus (passage par une sentinelle) ; s'il ne revient pas, la rafale est appliquée. */
const TV_BLUR_GRACE_MS = 350;
const BUBBLE_WIDTH = 210;
/** Curseur circulaire (diamètre fixe, bien visible sur TV / projecteur). */
const THUMB = 18;
/** Hauteur de la zone de piste (le curseur et son anneau y tiennent entièrement). */
const TRACK_BOX = 24;
/** Piste : 6 px au repos, 10 px avec le focus TV ou pendant le glissement. */
const TRACK_HEIGHT = 6;
const TRACK_HEIGHT_ACTIVE = 10;
const ACCENT = '#8B5CF6';
const ACCENT_ACTIVE = '#A78BFA';
const FOCUS_RING = '#FACC15';

/** Saut cumulé lisible : `+15s`, `-30s`, `+2 min 15s`. */
export function formatSeekDelta(seconds: number): string {
  const sign = seconds < 0 ? '-' : '+';
  const s = Math.round(Math.abs(seconds));
  if (s < 60) return `${sign}${s}s`;
  const rest = s % 60;
  return `${sign}${Math.floor(s / 60)} min${rest ? ` ${rest}s` : ''}`;
}

/** Paliers du D-Pad : 15 s au premier appui, puis 30 s, puis 1 min en appuis rapides. */
export function tvSeekStep(repeat: number): number {
  return repeat < 1 ? 15 : repeat < 5 ? 30 : 60;
}

export interface SeekBarProps {
  player: VideoPlayer;
  currentTime: number;
  /** Durée du flux, ou durée catalogue / TMDB en secours (secondes). */
  duration: number;
  bufferedPosition: number;
  isTV: boolean;
  /** TV : la barre reçoit le focus à l'ouverture de l'overlay (◀ / ▶ = seek, ▼ = boutons). */
  hasTVPreferredFocus?: boolean;
  /** Glisser / saut au D-Pad en cours : l'overlay ne doit pas se masquer. */
  onScrubbingChange: (active: boolean) => void;
  onActivity: () => void;
  /** TV : OK sur la barre sans saut en attente = Lecture / Pause. */
  onTogglePlay?: () => void;
}

/**
 * Barre de progression interactive.
 * - Mobile : toucher n'importe où = saut ; glisser = bulle `HH:MM:SS` qui suit
 *   le doigt, saut appliqué au relâchement.
 * - TV : barre focusable ; ◀ / ▶ reculent / avancent de 15 s, puis 30 s, puis
 *   1 min en appuis répétés, avec la cible affichée.
 */
export function SeekBar(props: SeekBarProps) {
  return props.isTV ? <TvSeekBar {...props} /> : <TouchSeekBar {...props} />;
}

/**
 * Position affichée après un saut : verrouillée sur la cible pendant au moins
 * `SEEK_LOCK_MS` (la progression du lecteur ne l'écrase pas), puis tant que le
 * lecteur n'a pas rejoint la cible (au plus `SEEK_HOLD_MAX_MS`).
 */
export function useSeekLock(currentTime: number) {
  // `fresh` : verrou strict (première seconde) ; ensuite, seulement tant que le lecteur est loin.
  const [lock, setLock] = useState<{ target: number; fresh: boolean } | null>(null);
  useEffect(() => {
    if (!lock) return;
    const timer = lock.fresh
      ? setTimeout(() => setLock({ target: lock.target, fresh: false }), SEEK_LOCK_MS)
      : setTimeout(() => setLock(null), SEEK_HOLD_MAX_MS - SEEK_LOCK_MS);
    return () => clearTimeout(timer);
  }, [lock]);
  const locked = lock !== null && (lock.fresh || Math.abs(currentTime - lock.target) > 2);
  return {
    shown: locked ? lock.target : currentTime,
    lockTo: (target: number) => setLock({ target, fresh: true }),
  };
}

// --- Mobile ---------------------------------------------------------------------------

function TouchSeekBar({
  player,
  currentTime,
  duration,
  bufferedPosition,
  onScrubbingChange,
  onActivity,
}: SeekBarProps) {
  const [width, setWidth] = useState(0);
  const [target, setTarget] = useState<number | null>(null);
  const { shown, lockTo } = useSeekLock(currentTime);

  // Le PanResponder est créé une seule fois : il lit ces refs, toujours à jour,
  // pour ne jamais travailler avec une durée ou une largeur figées à 0.
  const barWidthRef = useRef(0);
  const durationRef = useRef(duration);
  const currentTimeRef = useRef(currentTime);
  const isScrubbingRef = useRef(false);
  const startXRef = useRef(0);
  const callbacksRef = useRef({ player, onScrubbingChange, onActivity, lockTo });
  useEffect(() => {
    durationRef.current = duration;
    currentTimeRef.current = currentTime;
    callbacksRef.current = { player, onScrubbingChange, onActivity, lockTo };
  });

  // Refs lues uniquement dans les gestionnaires de gestes, jamais au rendu.
  // eslint-disable-next-line react-hooks/refs
  const [responder] = useState(() => {
    const toTime = (x: number) => {
      const w = barWidthRef.current;
      const d = durationRef.current;
      if (w <= 0 || d <= 0) return currentTimeRef.current;
      return ratioAt(x, w) * d;
    };
    const finish = (x: number | null) => {
      if (!isScrubbingRef.current) return;
      isScrubbingRef.current = false;
      const c = callbacksRef.current;
      if (x !== null && durationRef.current > 0) {
        const t = playerControls.seekTo(c.player, toTime(x), durationRef.current);
        c.lockTo(t);
      }
      setTarget(null);
      c.onScrubbingChange(false);
      c.onActivity();
    };
    const begin = (evt: GestureResponderEvent) => {
      isScrubbingRef.current = true;
      startXRef.current = evt.nativeEvent.locationX;
      setTarget(toTime(startXRef.current));
      callbacksRef.current.onScrubbingChange(true);
    };
    return PanResponder.create({
      // Capture : aucun conteneur parent (gestes plein écran, overlay) ne prend le geste.
      onStartShouldSetPanResponderCapture: () => true,
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponderCapture: () => isScrubbingRef.current,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => !isScrubbingRef.current,
      onShouldBlockNativeResponder: () => true,
      onPanResponderGrant: begin,
      onPanResponderMove: (_, g) => {
        if (isScrubbingRef.current) setTarget(toTime(startXRef.current + g.dx));
      },
      onPanResponderRelease: (_, g) => finish(startXRef.current + g.dx),
      onPanResponderTerminate: () => finish(null),
    });
  });

  const onLayout = (e: LayoutChangeEvent) => {
    barWidthRef.current = e.nativeEvent.layout.width;
    setWidth(e.nativeEvent.layout.width);
  };

  const position = target ?? shown;
  return (
    <View
      style={styles.touchArea}
      onLayout={onLayout}
      hitSlop={{ top: 12, bottom: 12 }}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Barre de progression"
      accessibilityValue={{
        min: 0,
        max: Math.round(duration),
        now: Math.round(position),
        text: formatTimecode(position),
      }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => {
        const t = position + (e.nativeEvent.actionName === 'increment' ? 30 : -15);
        lockTo(playerControls.seekTo(player, t, duration));
      }}
      {...responder.panHandlers}
    >
      <Track
        position={position}
        duration={duration}
        buffered={bufferedPosition}
        width={width}
        active={target !== null}
        bubble={target !== null ? formatTimecode(target) : null}
      />
    </View>
  );
}

// --- Android TV : saut cumulé au D-Pad -----------------------------------------------------

/**
 * Rafale d'appuis ◀ / ▶ : le premier appui saute immédiatement (15 s), les
 * appuis rapides suivants accélèrent (30 s puis 1 min) et sont cumulés, puis
 * appliqués en un seul saut à la fin de la rafale (un seul rechargement IPTV).
 */
export function useTvSeekAccumulator(
  player: VideoPlayer,
  duration: number,
  currentTime: number,
  /** Début (`true`) et fin (`false`) d'une rafale. */
  onBurst?: (active: boolean) => void,
) {
  const [target, setTarget] = useState<number | null>(null);
  /** Saut cumulé depuis le début de la série d'appuis (affiché « +45s → 00:12:45 »). */
  const [delta, setDelta] = useState(0);
  const { shown, lockTo } = useSeekLock(currentTime);
  const onBurstRef = useRef(onBurst);
  useEffect(() => {
    onBurstRef.current = onBurst;
  });
  const burst = useRef({
    dir: 0,
    repeat: 0,
    lastAt: 0,
    lastStepAt: 0,
    target: 0,
    /** Position au premier appui de la série. */
    origin: 0,
    timer: null as ReturnType<typeof setTimeout> | null,
  });

  const commit = () => {
    const b = burst.current;
    if (b.timer) clearTimeout(b.timer);
    b.timer = null;
    lockTo(playerControls.seekTo(player, b.target, duration));
    setTarget(null);
    onBurstRef.current?.(false);
  };

  // Démontage en pleine rafale (overlay affiché / masqué) : le saut cumulé est appliqué.
  const latest = useRef({ player, duration });
  useEffect(() => {
    latest.current = { player, duration };
  });
  useEffect(() => {
    const b = burst.current;
    const l = latest;
    const end = onBurstRef;
    return () => {
      if (!b.timer) return;
      clearTimeout(b.timer);
      b.timer = null;
      playerControls.seekTo(l.current.player, b.target, l.current.duration);
      end.current?.(false);
    };
  }, []);

  /** Appui ◀ (-1) ou ▶ (1) ; renvoie `false` si l'appui est ignoré (répétition trop rapide). */
  const press = (dir: 1 | -1): boolean => {
    const b = burst.current;
    const now = Date.now();
    if (now - b.lastStepAt < TV_DEBOUNCE_MS) return false;
    const repeated = dir === b.dir && now - b.lastAt < TV_REPEAT_GAP_MS;
    b.lastAt = now;
    const inBurst = b.timer !== null;
    b.repeat = repeated ? b.repeat + 1 : 0;
    b.dir = dir;
    b.lastStepAt = now;
    const base = inBurst ? b.target : player.currentTime;
    if (!repeated) b.origin = base;
    const max = duration > 0 ? duration - 1 : Number.POSITIVE_INFINITY;
    b.target = Math.max(0, Math.min(max, base + dir * tvSeekStep(b.repeat)));
    setTarget(b.target);
    setDelta(b.target - b.origin);
    if (!inBurst) onBurstRef.current?.(true);
    if (!inBurst && !repeated) {
      // Premier appui : saut immédiat ; la suite de la rafale est cumulée.
      lockTo(playerControls.seekTo(player, b.target, duration));
    }
    if (b.timer) clearTimeout(b.timer);
    b.timer = setTimeout(commit, TV_COMMIT_DELAY_MS);
    return true;
  };

  return {
    /** Cible en cours de rafale (affichée avant d'être appliquée). */
    target,
    /** Position à afficher : cible de la rafale, sinon dernier saut verrouillé, sinon lecteur. */
    position: target ?? shown,
    /** Saut cumulé de la série en cours (secondes, signé). */
    delta,
    press,
    flush: () => {
      if (burst.current.timer) commit();
    },
  };
}

function TvSeekBar({
  player,
  currentTime,
  duration,
  bufferedPosition,
  hasTVPreferredFocus,
  onScrubbingChange,
  onActivity,
  onTogglePlay,
}: SeekBarProps) {
  const [timelineFocused, setTimelineFocused] = useState(false);
  const [width, setWidth] = useState(0);
  const focusedRef = useRef(false);
  const seeker = useTvSeekAccumulator(player, duration, currentTime, onScrubbingChange);

  /**
   * OK sur la barre : applique la rafale de saut en attente, sinon Lecture / Pause immédiate.
   * Reçu par `useTVEventHandler` ET `onPress` : un seul effet par appui.
   */
  const okAt = useRef(0);
  const okPress = () => {
    const now = Date.now();
    if (now - okAt.current < 700) return;
    okAt.current = now;
    if (seeker.target !== null) seeker.flush();
    else onTogglePlay?.();
    onActivity();
  };

  // Barre focalisée : ◀ / ▶ (et ⏪ / ⏩) déplacent la lecture au lieu du focus ; ▼ rejoint les boutons.
  useTVEventHandler((event) => {
    if (!focusedRef.current || Number(event.eventKeyAction) === 1) return;
    switch (event.eventType) {
      case 'select':
        okPress();
        return;
      case 'right':
      case 'fastForward':
        if (seeker.press(1)) onActivity();
        return;
      case 'left':
      case 'rewind':
        if (seeker.press(-1)) onActivity();
        return;
    }
  });
  const focused = timelineFocused;

  // Focus à 3 zones : [◀ sentinelle] [barre] [▶ sentinelle] ; ▼ descend vers les boutons.
  const barRef = useRef<HostInstance>(null);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (blurTimer.current) clearTimeout(blurTimer.current);
    },
    [],
  );
  const sentinels = useFocusSentinels(barRef, (dir) => {
    if (seeker.press(dir)) onActivity();
  });

  const position = seeker.position;
  return (
    <View style={styles.tvGuide}>
      <FocusSentinel onFocus={sentinels.onLeftFocus} />
      <Focusable
        ref={barRef}
        focusable
        hasTVPreferredFocus={hasTVPreferredFocus}
        focusScale={1}
        style={styles.tvArea}
        focusedStyle={styles.tvAreaFocused}
        onFocus={() => {
          if (blurTimer.current) clearTimeout(blurTimer.current);
          blurTimer.current = null;
          focusedRef.current = true;
          setTimelineFocused(true);
          onActivity();
        }}
        onBlur={() => {
          focusedRef.current = false;
          sentinels.onTargetBlur();
          // Passage éclair par une sentinelle : la barre reste « active » et la rafale continue.
          if (blurTimer.current) clearTimeout(blurTimer.current);
          blurTimer.current = setTimeout(() => {
            blurTimer.current = null;
            if (focusedRef.current) return;
            setTimelineFocused(false);
            seeker.flush();
          }, TV_BLUR_GRACE_MS);
        }}
        onPress={okPress}
        accessibilityRole="adjustable"
        accessibilityLabel="Barre de progression"
        accessibilityHint="Gauche ou droite pour reculer ou avancer, appuis répétés pour accélérer"
      >
        <View style={styles.tvInner} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
          <Track
            position={position}
            duration={duration}
            buffered={bufferedPosition}
            width={width}
            active={focused}
            // Infobulle au-dessus du curseur pendant le seek uniquement (minutage cible).
            bubble={seeker.target !== null ? `${formatSeekDelta(seeker.delta)} → ${formatTimecode(seeker.target)}` : null}
          />
        </View>
      </Focusable>
      <FocusSentinel onFocus={sentinels.onRightFocus} />
    </View>
  );
}

/**
 * TV, overlay masqué : barre de progression non interactive affichée brièvement
 * pendant un saut à la télécommande, avec le nouveau minutage.
 */
export function SeekHud({
  position,
  duration,
  buffered,
  delta,
}: {
  position: number;
  duration: number;
  buffered: number;
  /** Saut cumulé (secondes) : affiché « +15s → 00:12:45 » ; 0 = position seule. */
  delta: number;
}) {
  const [width, setWidth] = useState(0);
  return (
    <View style={styles.hud} pointerEvents="none">
      <Text style={styles.hudTime}>
        {delta !== 0 ? `${delta > 0 ? '⏩' : '⏪'} ${formatSeekDelta(delta)} → ` : ''}
        {formatTimecode(position)}
        {duration > 0 ? <Text style={styles.hudTotal}> / {formatClock(duration)}</Text> : null}
      </Text>
      <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        <Track position={position} duration={duration} buffered={buffered} width={width} active bubble={null} />
      </View>
    </View>
  );
}

// --- Rendu commun ------------------------------------------------------------------------

function Track({
  position,
  duration,
  buffered,
  width,
  active,
  bubble,
}: {
  position: number;
  duration: number;
  buffered: number;
  width: number;
  active: boolean;
  bubble: string | null;
}) {
  const ratio = duration > 0 ? Math.min(1, Math.max(0, position / duration)) : 0;
  const bufferedRatio = duration > 0 ? Math.min(1, Math.max(0, buffered / duration)) : 0;
  // La piste est en retrait d'un demi-curseur de chaque côté : le centre du curseur tombe
  // exactement sur le pourcentage d'avancement, sans jamais déborder du cadre de focus.
  const trackWidth = Math.max(0, width - THUMB);
  const x = THUMB / 2 + ratio * trackWidth;
  return (
    <View style={styles.trackBox} pointerEvents="none">
      {bubble ? (
        <>
          <View
            style={[
              styles.bubble,
              {
                left: Math.min(Math.max(0, x - BUBBLE_WIDTH / 2), Math.max(0, width - BUBBLE_WIDTH)),
              },
            ]}
          >
            <Text style={styles.bubbleText}>{bubble}</Text>
          </View>
          <View style={[styles.bubbleArrow, { left: x - 5 }]} />
        </>
      ) : null}
      <View style={[styles.track, active && styles.trackActive]}>
        <View style={[styles.buffered, { width: `${bufferedRatio * 100}%` }]} />
        <View style={[styles.fill, active && styles.fillActive, { width: `${ratio * 100}%` }]} />
      </View>
      <View style={[styles.thumb, active && styles.thumbActive, { left: x - THUMB / 2 }]} />
    </View>
  );
}

/** Abscisse (dans la zone mesurée) → fraction 0..1 de la piste, retrait du curseur compris. */
function ratioAt(x: number, width: number): number {
  const trackWidth = width - THUMB;
  if (trackWidth <= 0) return 0;
  return Math.min(1, Math.max(0, (x - THUMB / 2) / trackWidth));
}

const styles = StyleSheet.create({
  /** Zone tactile haute (36 px + marge) autour d'une piste fine : facile à attraper au doigt. */
  touchArea: {
    flex: 1,
    alignSelf: 'stretch',
    height: 36,
    justifyContent: 'center',
  },
  /** Toute la largeur disponible : sans largeur explicite la barre s'écrasait au centre (TV). */
  tvGuide: {
    flex: 1,
    width: '100%',
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
  },
  /** Cadre de focus TV : il épouse la zone de piste (même rayon, aucun padding horizontal). */
  tvArea: {
    flex: 1,
    alignSelf: 'stretch',
    justifyContent: 'center',
    borderRadius: TRACK_BOX / 2 + 2,
    paddingHorizontal: 0,
    paddingVertical: 2,
  },
  tvAreaFocused: {
    backgroundColor: 'rgba(255,255,255,0.08)',
    shadowOpacity: 0,
    elevation: 0,
  },
  tvInner: {
    width: '100%',
    alignSelf: 'stretch',
    height: TRACK_BOX,
    justifyContent: 'center',
  },
  trackBox: {
    width: '100%',
    alignSelf: 'stretch',
    height: TRACK_BOX,
    justifyContent: 'center',
    paddingHorizontal: THUMB / 2,
  },
  /** Piste de fond : 6 px au repos… */
  track: {
    height: TRACK_HEIGHT,
    borderRadius: 5,
    backgroundColor: 'rgba(255,255,255,0.28)',
    overflow: 'hidden',
  },
  /** … 10 px avec le focus TV ou pendant le glissement. */
  trackActive: {
    height: TRACK_HEIGHT_ACTIVE,
  },
  buffered: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(255,255,255,0.35)',
  },
  fill: {
    height: '100%',
    borderRadius: 5,
    backgroundColor: ACCENT,
  },
  fillActive: {
    backgroundColor: ACCENT_ACTIVE,
  },
  /** Curseur centré verticalement sur la piste (zone de `TRACK_BOX` px). */
  thumb: {
    position: 'absolute',
    top: (TRACK_BOX - THUMB) / 2,
    width: THUMB,
    height: THUMB,
    borderRadius: THUMB / 2,
    backgroundColor: '#FFFFFF',
    shadowColor: '#000',
    shadowOpacity: 0.5,
    shadowRadius: 3,
    elevation: 3,
  },
  /** Anneau jaune quand la barre a le focus TV (ou pendant le glissement). */
  thumbActive: {
    borderWidth: 3,
    borderColor: FOCUS_RING,
  },
  bubble: {
    position: 'absolute',
    bottom: 28,
    width: BUBBLE_WIDTH,
    paddingVertical: 5,
    borderRadius: 8,
    alignItems: 'center',
    backgroundColor: 'rgba(10,12,20,0.92)',
    borderWidth: 1,
    borderColor: colors.focus,
  },
  /** Pointe de l'infobulle, à l'aplomb du curseur. */
  bubbleArrow: {
    position: 'absolute',
    bottom: 24,
    width: 10,
    height: 10,
    transform: [{ rotate: '45deg' }],
    backgroundColor: 'rgba(10,12,20,0.92)',
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.focus,
  },
  bubbleText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  hud: {
    position: 'absolute',
    left: 48,
    right: 48,
    bottom: 40,
    gap: 10,
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderRadius: 14,
    backgroundColor: 'rgba(0,0,0,0.7)',
  },
  hudTime: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  hudTotal: {
    color: colors.textMuted,
    fontSize: 16,
    fontWeight: '600',
  },
});
