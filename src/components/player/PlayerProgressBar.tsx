import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useEvent } from 'expo';
import type { VideoPlayer } from 'expo-video';

import { SeekBar } from './SeekBar';
import { effectiveDuration, formatTimecode } from './playerControls';
import { EpgProgressBar, formatTime } from '../epg/EpgViews';
import { colors } from '@/theme';
import type { EpgProgramme } from '@/types/models';

export interface PlayerProgressBarProps {
  player: VideoPlayer;
  /** Durée catalogue / TMDB (secondes) si le flux ne remonte pas la sienne. */
  knownDuration: number;
  isTV: boolean;
  /** TV : la barre reçoit le focus à l'ouverture de l'overlay. */
  hasTVPreferredFocus: boolean;
  /** Doivent être stables (`useCallback` / setter d'état) : sinon le `memo` ne sert à rien. */
  onScrubbingChange: (active: boolean) => void;
  onActivity: () => void;
  /** TV : OK sur la barre (sans saut en attente) = Lecture / Pause. Stable aussi. */
  onTogglePlay?: () => void;
}

/**
 * Timeline VOD : temps écoulé à gauche (`00:42:15`), barre interactive, temps
 * restant (`-01:18:20`) et durée totale (`02:00:35`) à droite.
 *
 * Seul composant de l'overlay abonné à `timeUpdate` : la progression du lecteur
 * ne re-rend que lui (jamais l'écran vidéo ni les boutons). `memo` : un rendu du
 * parent (minuterie de masquage, appui sur un bouton) ne le re-rend pas non plus.
 */
export const PlayerProgressBar = memo(function PlayerProgressBar({
  player,
  knownDuration,
  isTV,
  hasTVPreferredFocus,
  onScrubbingChange,
  onActivity,
  onTogglePlay,
}: PlayerProgressBarProps) {
  const time = useEvent(player, 'timeUpdate', {
    currentTime: player.currentTime,
    currentLiveTimestamp: null,
    currentOffsetFromLive: null,
    bufferedPosition: player.bufferedPosition,
  });
  // Durée du flux, sinon durée catalogue / TMDB : la barre reste utilisable.
  const duration = effectiveDuration(player, knownDuration);
  if (duration <= 0) return null;
  const elapsed = Math.min(time.currentTime, duration);

  return (
    <View style={styles.row}>
      <Text style={[styles.time, styles.elapsed]}>{formatTimecode(elapsed)}</Text>
      <View style={styles.bar}>
        <SeekBar
          player={player}
          currentTime={time.currentTime}
          duration={duration}
          bufferedPosition={time.bufferedPosition}
          isTV={isTV}
          hasTVPreferredFocus={hasTVPreferredFocus}
          onScrubbingChange={onScrubbingChange}
          onActivity={onActivity}
          onTogglePlay={onTogglePlay}
        />
      </View>
      <View style={styles.right}>
        <Text style={styles.time}>-{formatTimecode(duration - elapsed)}</Text>
        <Text style={styles.total}>{formatTimecode(duration)}</Text>
      </View>
    </View>
  );
});

/**
 * Direct : progression horaire de l'émission en cours (EPG) à la place de la
 * timeline VOD : `20:00 ━━━━━━━━──── 21:30`.
 */
export const LiveProgrammeBar = memo(function LiveProgrammeBar({ programme }: { programme?: EpgProgramme }) {
  if (!programme) return null;
  return (
    <View style={styles.row}>
      <Text style={[styles.time, styles.elapsed]}>{formatTime(programme.start)}</Text>
      <View style={styles.liveTrack}>
        <EpgProgressBar programme={programme} height={5} />
      </View>
      <Text style={styles.time}>{formatTime(programme.end)}</Text>
    </View>
  );
});

const styles = StyleSheet.create({
  /** Largeur explicite : sous un parent `alignItems: 'center'` la barre s'écrasait au centre (TV). */
  row: {
    width: '100%',
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  /** Conteneur interne de la barre : prend toute la place entre les deux minutages. */
  bar: {
    flex: 1,
    alignSelf: 'stretch',
    justifyContent: 'center',
    minWidth: 0,
    minHeight: 36,
  },
  time: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    textShadowColor: 'rgba(0,0,0,0.6)',
    textShadowRadius: 4,
  },
  elapsed: {
    minWidth: 64,
  },
  right: {
    minWidth: 72,
    alignItems: 'flex-end',
  },
  total: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  liveTrack: {
    flex: 1,
  },
});
