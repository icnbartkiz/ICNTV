import { useEffect, useRef, useState } from 'react';
import {
  PanResponder,
  StyleSheet,
  Text,
  TVFocusGuideView,
  useTVEventHandler,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import type { VideoPlayer } from 'expo-video';

import { Focusable } from '../Focusable';
import { formatTimecode, playerControls } from './playerControls';
import { colors } from '@/theme';

/** Après un saut, la position affichée reste sur la cible le temps que le lecteur la rejoigne. */
const COMMIT_HOLD_MS = 2500;
/** TV : délai sans appui avant d'appliquer le saut cumulé. */
const TV_COMMIT_DELAY_MS = 700;
/** TV : deux appuis plus rapprochés = appui maintenu (répétition de touche). */
const TV_HOLD_GAP_MS = 450;
/** TV : cadence maximale des paliers pendant l'appui maintenu. */
const TV_MIN_STEP_INTERVAL_MS = 120;
const BUBBLE_WIDTH = 120;

export interface SeekBarProps {
  player: VideoPlayer;
  currentTime: number;
  duration: number;
  bufferedPosition: number;
  isTV: boolean;
  /** Glisser / saut au D-Pad en cours : l'overlay ne doit pas se masquer. */
  onScrubbingChange: (active: boolean) => void;
  onActivity: () => void;
}

/**
 * Barre de progression interactive.
 * - Mobile : toucher n'importe où = saut ; glisser = bulle `HH:MM:SS` qui suit
 *   le doigt, saut appliqué au relâchement.
 * - TV : barre focusable ; ◀ / ▶ reculent / avancent par paliers de 10 s, puis
 *   30 s, puis 1 min en appui maintenu, avec la cible affichée avant le saut.
 */
export function SeekBar(props: SeekBarProps) {
  return props.isTV ? <TvSeekBar {...props} /> : <TouchSeekBar {...props} />;
}

/** Position affichée : cible en cours, sinon dernier saut tant que le lecteur ne l'a pas rejoint. */
function useDisplayedTime(currentTime: number) {
  const [committed, setCommitted] = useState<number | null>(null);
  useEffect(() => {
    if (committed === null) return;
    const timer = setTimeout(() => setCommitted(null), COMMIT_HOLD_MS);
    return () => clearTimeout(timer);
  }, [committed]);
  const shown = committed !== null && Math.abs(currentTime - committed) > 2 ? committed : currentTime;
  return { shown, commit: setCommitted };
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
  const { shown, commit } = useDisplayedTime(currentTime);

  // Le PanResponder est créé une fois : il lit toujours les dernières valeurs.
  const latest = useRef({
    width,
    duration,
    player,
    onScrubbingChange,
    onActivity,
    commit,
  });
  useEffect(() => {
    latest.current = {
      width,
      duration,
      player,
      onScrubbingChange,
      onActivity,
      commit,
    };
  });
  const startX = useRef(0);

  // Refs lues uniquement dans les gestionnaires de gestes, jamais au rendu.
  // eslint-disable-next-line react-hooks/refs
  const [responder] = useState(() => {
    const toTime = (x: number) => {
      const { width: w, duration: d } = latest.current;
      return w > 0 ? Math.min(1, Math.max(0, x / w)) * d : 0;
    };
    const end = (x: number | null) => {
      const l = latest.current;
      if (x !== null) {
        const t = toTime(x);
        playerControls.seekTo(l.player, t);
        l.commit(t);
      }
      setTarget(null);
      l.onScrubbingChange(false);
      l.onActivity();
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      // Le geste plein écran (luminosité / volume) ne doit pas voler le glisser.
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (evt) => {
        startX.current = evt.nativeEvent.locationX;
        setTarget(toTime(startX.current));
        latest.current.onScrubbingChange(true);
      },
      onPanResponderMove: (_, g) => setTarget(toTime(startX.current + g.dx)),
      onPanResponderRelease: (_, g) => end(startX.current + g.dx),
      onPanResponderTerminate: () => end(null),
    });
  });

  const position = target ?? shown;
  return (
    <View
      style={styles.touchArea}
      onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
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
        playerControls.seekTo(player, t);
        commit(t);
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

// --- Android TV -------------------------------------------------------------------------

function TvSeekBar({ player, currentTime, duration, bufferedPosition, onScrubbingChange, onActivity }: SeekBarProps) {
  const [focused, setFocused] = useState(false);
  const [width, setWidth] = useState(0);
  const [target, setTarget] = useState<number | null>(null);
  const { shown, commit } = useDisplayedTime(currentTime);
  const hold = useRef({
    focused: false,
    dir: 0,
    count: 0,
    lastAt: 0,
    lastStepAt: 0,
    target: 0,
    timer: null as ReturnType<typeof setTimeout> | null,
  });

  const apply = () => {
    const h = hold.current;
    if (h.timer) clearTimeout(h.timer);
    h.timer = null;
    playerControls.seekTo(player, h.target);
    commit(h.target);
    setTarget(null);
    onScrubbingChange(false);
  };

  useEffect(() => {
    const h = hold.current;
    return () => {
      if (h.timer) clearTimeout(h.timer);
    };
  }, []);

  useTVEventHandler((event) => {
    const h = hold.current;
    if (!h.focused || Number(event.eventKeyAction) === 1) return;
    if (event.eventType === 'select') {
      if (h.timer) apply();
      return;
    }
    if (event.eventType !== 'left' && event.eventType !== 'right') return;
    const dir = event.eventType === 'right' ? 1 : -1;
    const now = Date.now();
    const held = dir === h.dir && now - h.lastAt < TV_HOLD_GAP_MS;
    h.lastAt = now;
    if (held && now - h.lastStepAt < TV_MIN_STEP_INTERVAL_MS) return;
    h.count = held ? h.count + 1 : 0;
    h.dir = dir;
    h.lastStepAt = now;
    // Paliers progressifs : 10 s, puis 30 s, puis 1 min.
    const step = h.count < 5 ? 10 : h.count < 15 ? 30 : 60;
    const base = h.timer ? h.target : player.currentTime;
    h.target = Math.max(0, Math.min(duration - 1, base + dir * step));
    setTarget(h.target);
    onScrubbingChange(true);
    onActivity();
    if (h.timer) clearTimeout(h.timer);
    h.timer = setTimeout(apply, TV_COMMIT_DELAY_MS);
  });

  const position = target ?? shown;
  return (
    // Gauche / droite restent sur la barre (sinon le focus partirait vers un bouton).
    <TVFocusGuideView trapFocusLeft trapFocusRight style={styles.tvGuide}>
      <Focusable
        focusScale={1}
        style={styles.tvArea}
        focusedStyle={styles.tvAreaFocused}
        onFocus={() => {
          hold.current.focused = true;
          setFocused(true);
          onActivity();
        }}
        onBlur={() => {
          hold.current.focused = false;
          setFocused(false);
          if (hold.current.timer) apply();
        }}
        accessibilityRole="adjustable"
        accessibilityLabel="Barre de progression"
        accessibilityHint="Gauche ou droite pour reculer ou avancer, maintenir pour accélérer"
      >
        <View style={styles.tvInner} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
          <Track
            position={position}
            duration={duration}
            buffered={bufferedPosition}
            width={width}
            active={focused}
            bubble={
              target !== null
                ? `${target > currentTime ? '⏩' : '⏪'} ${formatTimecode(target)}`
                : focused
                  ? formatTimecode(position)
                  : null
            }
          />
        </View>
      </Focusable>
    </TVFocusGuideView>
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
  const x = ratio * width;
  return (
    <View style={styles.trackBox} pointerEvents="none">
      {bubble ? (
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
      ) : null}
      <View style={[styles.track, active && styles.trackActive]}>
        <View style={[styles.buffered, { width: `${bufferedRatio * 100}%` }]} />
        <View style={[styles.fill, { width: `${ratio * 100}%` }]} />
      </View>
      <View style={[styles.thumb, active && styles.thumbActive, { left: x - (active ? 9 : 6) }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  /** Zone tactile haute (36 px) autour d'une piste fine : facile à attraper au doigt. */
  touchArea: {
    flex: 1,
    height: 36,
    justifyContent: 'center',
  },
  tvGuide: {
    flex: 1,
  },
  tvArea: {
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 10,
  },
  tvAreaFocused: {
    backgroundColor: 'rgba(255,255,255,0.08)',
    shadowOpacity: 0,
    elevation: 0,
  },
  tvInner: {
    height: 18,
    justifyContent: 'center',
  },
  trackBox: {
    height: 18,
    justifyContent: 'center',
  },
  track: {
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.2)',
    overflow: 'hidden',
  },
  trackActive: {
    height: 8,
    borderRadius: 4,
  },
  buffered: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(255,255,255,0.25)',
  },
  fill: {
    height: '100%',
    backgroundColor: colors.focus,
  },
  thumb: {
    position: 'absolute',
    top: 3,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: colors.text,
  },
  thumbActive: {
    top: 0,
    width: 18,
    height: 18,
    borderRadius: 9,
  },
  bubble: {
    position: 'absolute',
    bottom: 22,
    width: BUBBLE_WIDTH,
    paddingVertical: 4,
    borderRadius: 8,
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.85)',
    borderWidth: 1,
    borderColor: colors.focus,
  },
  bubbleText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
});
