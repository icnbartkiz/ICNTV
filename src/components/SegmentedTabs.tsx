import { StyleSheet, Text, View } from 'react-native';

import { Focusable } from './Focusable';
import { colors } from '@/theme';

export interface TabOption<T extends string> {
  value: T;
  label: string;
}

interface SegmentedTabsProps<T extends string> {
  options: TabOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Donne le focus initial à l'onglet actif (TV). */
  hasTVPreferredFocus?: boolean;
  /**
   * Changer d'onglet dès le focus D-Pad (défaut). À désactiver quand un focus
   * involontaire (clavier virtuel qui se ferme…) ne doit jamais changer d'onglet.
   */
  changeOnFocus?: boolean;
}

/**
 * Onglets navigables au D-Pad : sur TV, l'onglet change dès qu'il reçoit le focus
 * (comme les apps TV natives) ; en tactile, au toucher.
 */
export function SegmentedTabs<T extends string>({
  options,
  value,
  onChange,
  hasTVPreferredFocus,
  changeOnFocus = true,
}: SegmentedTabsProps<T>) {
  return (
    <View style={styles.row} accessibilityRole="tablist">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Focusable
            key={option.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            hasTVPreferredFocus={hasTVPreferredFocus && active}
            onPress={() => onChange(option.value)}
            onFocus={changeOnFocus ? () => onChange(option.value) : undefined}
            focusScale={1}
            style={[styles.tab, active && styles.tabActive]}
          >
            <Text style={[styles.label, active && styles.labelActive]}>{option.label}</Text>
          </Focusable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    backgroundColor: colors.surface,
    padding: 6,
    borderRadius: 14,
    alignSelf: 'flex-start',
  },
  tab: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 10,
  },
  tabActive: {
    backgroundColor: colors.primary,
  },
  label: {
    color: colors.textMuted,
    fontSize: 15,
    fontWeight: '700',
  },
  labelActive: {
    color: colors.text,
  },
});
