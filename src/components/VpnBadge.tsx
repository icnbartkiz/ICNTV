import { StyleSheet, Text, View } from 'react-native';

import type { VpnStatus } from '@/services/vpn';
import { colors } from '@/theme';

const LABELS: Record<VpnStatus, string> = {
  connected: 'VPN Connecté',
  disconnected: 'VPN Déconnecté',
  offline: 'Hors ligne',
  unknown: 'VPN …',
};

const TONES: Record<VpnStatus, string> = {
  connected: colors.success,
  disconnected: colors.warning,
  offline: colors.danger,
  unknown: colors.textMuted,
};

/** Pastille d'état VPN (vert = connecté, orange = déconnecté). */
export function VpnBadge({ status, compact }: { status: VpnStatus; compact?: boolean }) {
  const tone = TONES[status];
  return (
    <View
      style={[styles.badge, compact && styles.compact, { borderColor: tone }]}
      accessibilityRole="text"
      accessibilityLabel={LABELS[status]}
    >
      <View style={[styles.dot, { backgroundColor: tone }]} />
      <Text style={[styles.label, compact && styles.labelCompact, { color: tone }]}>{LABELS[status]}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    backgroundColor: 'rgba(255,255,255,0.04)',
  },
  compact: {
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  label: {
    fontSize: 13,
    fontWeight: '700',
  },
  labelCompact: {
    fontSize: 12,
  },
});
