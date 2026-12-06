import { StyleSheet, Text, View } from 'react-native';

import { Focusable } from './Focusable';
import { colors } from '@/theme';

interface ToggleRowProps {
  label: string;
  description?: string;
  value: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  hasTVPreferredFocus?: boolean;
}

/** Interrupteur navigable au D-Pad (OK pour basculer) et au toucher. */
export function ToggleRow({ label, description, value, onChange, disabled, hasTVPreferredFocus }: ToggleRowProps) {
  return (
    <Focusable
      onPress={() => onChange(!value)}
      disabled={disabled}
      hasTVPreferredFocus={hasTVPreferredFocus}
      focusScale={1.02}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled: !!disabled }}
      accessibilityLabel={label}
      style={styles.row}
    >
      <View style={styles.texts}>
        <Text style={styles.label}>{label}</Text>
        {description ? <Text style={styles.description}>{description}</Text> : null}
      </View>
      <View style={[styles.track, value && styles.trackOn]}>
        <View style={[styles.thumb, value && styles.thumbOn]} />
      </View>
    </Focusable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: colors.surface,
  },
  texts: {
    flex: 1,
    gap: 2,
  },
  label: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '600',
  },
  description: {
    color: colors.textMuted,
    fontSize: 13,
  },
  track: {
    width: 46,
    height: 26,
    borderRadius: 13,
    padding: 3,
    backgroundColor: colors.border,
  },
  trackOn: {
    backgroundColor: colors.primary,
  },
  thumb: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.textMuted,
  },
  thumbOn: {
    backgroundColor: colors.text,
    transform: [{ translateX: 20 }],
  },
});
