import { memo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { Focusable } from '@/components/Focusable';
import { colors } from '@/theme';

export interface PlaylistChoice {
  id: string;
  name: string;
}

interface Props {
  /** `allValue` = Toutes (fusion dédoublonnée), sinon id de playlist. */
  value: string;
  allValue: string;
  choices: PlaylistChoice[];
  isTV: boolean;
  /** Identités stables attendues. */
  onChange: (value: string) => void;
  onFocus?: () => void;
}

/**
 * Puces discrètes au-dessus des Tendances : « Toutes » + une par playlist.
 * Jamais `disabled` (le D-Pad passe librement des puces aux cartes en dessous) ;
 * la puce active est simplement mise en évidence.
 */
export const TrendingPlaylistChips = memo(function TrendingPlaylistChips({
  value,
  allValue,
  choices,
  isTV,
  onChange,
  onFocus,
}: Props) {
  const options = [{ id: allValue, name: 'Toutes' }, ...choices];
  return (
    <View style={[styles.root, isTV && styles.rootTV]}>
      <Text style={styles.label}>🔥 Tendances :</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {options.map((o) => {
          const selected = o.id === value;
          return (
            <Focusable
              key={o.id}
              onPress={() => {
                if (!selected) onChange(o.id);
              }}
              onFocus={onFocus}
              focusScale={1.06}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={`Tendances : ${o.name}`}
              style={[styles.chip, isTV && styles.chipTV, selected && styles.chipSelected]}
            >
              <Text style={[styles.text, isTV && styles.textTV, selected && styles.textSelected]} numberOfLines={1}>
                {o.name}
              </Text>
            </Focusable>
          );
        })}
      </ScrollView>
    </View>
  );
});

const styles = StyleSheet.create({
  root: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  rootTV: {
    paddingHorizontal: 64,
  },
  label: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '700',
  },
  row: {
    gap: 8,
    paddingVertical: 4,
    paddingRight: 16,
  },
  chip: {
    maxWidth: 220,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipTV: {
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  chipSelected: {
    backgroundColor: 'rgba(0,210,255,0.22)',
    borderColor: '#00D2FF',
  },
  text: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '700',
  },
  textTV: {
    fontSize: 15,
  },
  textSelected: {
    color: colors.text,
  },
});
