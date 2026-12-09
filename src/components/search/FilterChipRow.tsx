import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { Focusable } from '@/components/Focusable';
import { CONTENT_LANGUAGES, LANGUAGE_LABELS, type ContentLanguage } from '@/services/catalog/languageDetector';
import { colors } from '@/theme';

export interface ChipOption<T> {
  value: T;
  label: string;
}

/** Options « Langue » : Toutes + les 8 langues reconnues. */
export const LANGUAGE_OPTIONS: ChipOption<ContentLanguage | null>[] = [
  { value: null, label: 'Toutes' },
  ...CONTENT_LANGUAGES.map((l) => ({ value: l, label: LANGUAGE_LABELS[l] })),
];

interface FilterChipRowProps<T> {
  label: string;
  options: ChipOption<T>[];
  value: T;
  onChange: (value: T) => void;
}

/** Rangée défilante de puces à choix unique (tactile et D-Pad). */
export function FilterChipRow<T extends string | null>({ label, options, value, onChange }: FilterChipRowProps<T>) {
  return (
    <View style={styles.root}>
      <Text style={styles.label}>{label}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} keyboardShouldPersistTaps="handled">
        {options.map((o) => {
          const selected = o.value === value;
          return (
            <Focusable
              key={o.value ?? '__all__'}
              onPress={() => onChange(o.value)}
              focusScale={1.06}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={`${label} : ${o.label}`}
              style={[styles.chip, selected && styles.chipSelected]}
            >
              <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{o.label}</Text>
            </Focusable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  label: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '700',
    minWidth: 52,
  },
  row: {
    gap: 8,
    paddingVertical: 4,
    paddingRight: 8,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipSelected: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  chipText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  chipTextSelected: {
    color: '#fff',
  },
});
