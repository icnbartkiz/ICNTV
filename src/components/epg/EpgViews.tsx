import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { useNow } from '@/hooks/useNow';
import { findCurrent } from '@/services/epg/epgService';
import { colors } from '@/theme';
import type { EpgProgramme } from '@/types/models';

export function formatTime(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const formatRange = (p: EpgProgramme) => `${formatTime(p.start)} - ${formatTime(p.end)}`;

export function progressOf(p: EpgProgramme, now: number): number {
  return Math.min(1, Math.max(0, (now - p.start) / (p.end - p.start)));
}

export function EpgProgressBar({ programme, height = 4 }: { programme: EpgProgramme; height?: number }) {
  const now = useNow();
  return (
    <View style={[styles.track, { height, borderRadius: height / 2 }]}>
      <View
        style={[
          styles.fill,
          { width: `${progressOf(programme, now) * 100}%`, borderRadius: height / 2 },
        ]}
      />
    </View>
  );
}

/** Ligne compacte « programme en cours » (listes de chaînes). */
export function EpgNowLine({ programmes, loading }: { programmes: EpgProgramme[]; loading: boolean }) {
  const now = useNow();
  const current = findCurrent(programmes, now);
  if (loading) return <Text style={styles.muted}>…</Text>;
  if (!current) return <Text style={styles.muted}>Pas d’information programme</Text>;
  return (
    <View style={styles.nowLine}>
      <Text style={styles.nowTitle} numberOfLines={1}>
        {formatTime(current.start)} · {current.title}
      </Text>
      <EpgProgressBar programme={current} height={3} />
    </View>
  );
}

interface EpgDetailsProps {
  programmes: EpgProgramme[];
  loading: boolean;
  error: string | null;
  /** Nombre de programmes à venir listés. */
  upcomingCount?: number;
  large?: boolean;
}

/** Panneau détaillé : programme en cours (horaires, progression, résumé) + à venir. */
export function EpgDetails({ programmes, loading, error, upcomingCount = 6, large }: EpgDetailsProps) {
  const now = useNow();
  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.text} />
      </View>
    );
  }
  if (error) return <Text style={styles.muted}>Guide indisponible : {error}</Text>;

  const current = findCurrent(programmes, now);
  const next = programmes.filter((p) => p.start >= (current?.end ?? now)).slice(0, upcomingCount);
  if (!current && next.length === 0) {
    return <Text style={styles.muted}>Aucune information de programme pour cette chaîne.</Text>;
  }

  return (
    <View style={styles.details}>
      {current ? (
        <View style={styles.current}>
          <Text style={styles.label}>EN CE MOMENT · {formatRange(current)}</Text>
          <Text style={[styles.currentTitle, large && styles.currentTitleLarge]} numberOfLines={2}>
            {current.title}
          </Text>
          <EpgProgressBar programme={current} height={large ? 6 : 4} />
          <Text style={styles.muted}>
            Reste {Math.max(0, Math.round((current.end - now) / 60_000))} min
          </Text>
          {current.description ? (
            <Text style={styles.description} numberOfLines={large ? 4 : 3}>
              {current.description}
            </Text>
          ) : null}
        </View>
      ) : null}
      {next.length > 0 ? (
        <View style={styles.upcoming}>
          <Text style={styles.label}>À SUIVRE</Text>
          {next.map((p) => (
            <View key={`${p.start}-${p.title}`} style={styles.upcomingRow}>
              <Text style={styles.upcomingTime}>{formatTime(p.start)}</Text>
              <Text style={styles.upcomingTitle} numberOfLines={1}>
                {p.title}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    backgroundColor: 'rgba(255,255,255,0.15)',
    overflow: 'hidden',
    width: '100%',
  },
  fill: {
    height: '100%',
    backgroundColor: colors.focus,
  },
  muted: {
    color: colors.textMuted,
    fontSize: 13,
  },
  nowLine: {
    gap: 4,
  },
  nowTitle: {
    color: colors.textMuted,
    fontSize: 13,
  },
  center: {
    padding: 16,
    alignItems: 'center',
  },
  details: {
    gap: 16,
  },
  current: {
    gap: 6,
  },
  label: {
    color: colors.focus,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1,
  },
  currentTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '800',
  },
  currentTitleLarge: {
    fontSize: 22,
  },
  description: {
    color: colors.textMuted,
    fontSize: 14,
    lineHeight: 20,
  },
  upcoming: {
    gap: 6,
  },
  upcomingRow: {
    flexDirection: 'row',
    gap: 12,
  },
  upcomingTime: {
    color: colors.textMuted,
    fontSize: 14,
    fontVariant: ['tabular-nums'],
    width: 48,
  },
  upcomingTitle: {
    color: colors.text,
    fontSize: 14,
    flex: 1,
  },
});
