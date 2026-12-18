import type { Ref } from 'react';
import { ActivityIndicator, StyleSheet, Text, type HostInstance, type StyleProp, type ViewStyle } from 'react-native';

import { Focusable } from './Focusable';
import { colors } from '@/theme';

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';

export interface ButtonProps {
  label: string;
  onPress: () => void;
  variant?: Variant;
  disabled?: boolean;
  loading?: boolean;
  hasTVPreferredFocus?: boolean;
  style?: StyleProp<ViewStyle>;
  /** Focus D-Pad / clavier reçu. */
  onFocus?: () => void;
  /** Focus D-Pad / clavier perdu. */
  onBlur?: () => void;
  /** Vue native (focus impératif TV : rendre le focus après une modale). */
  ref?: Ref<HostInstance>;
}

const BACKGROUNDS: Record<Variant, string> = {
  primary: colors.primary,
  secondary: colors.surfaceAlt,
  danger: colors.danger,
  ghost: 'transparent',
};

export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled,
  loading,
  hasTVPreferredFocus,
  style,
  onFocus,
  onBlur,
  ref,
}: ButtonProps) {
  return (
    <Focusable
      ref={ref}
      // Chargement : le bouton n'est PAS désactivé (il garderait mal le focus sur Android TV),
      // les appuis supplémentaires sont ignorés et un indicateur remplace le libellé.
      onPress={() => {
        if (loading || disabled) return;
        onPress();
      }}
      disabled={disabled}
      accessibilityState={{ disabled: !!disabled, busy: !!loading }}
      hasTVPreferredFocus={hasTVPreferredFocus}
      onFocus={onFocus ? () => onFocus() : undefined}
      onBlur={onBlur ? () => onBlur() : undefined}
      accessibilityLabel={label}
      style={[styles.button, { backgroundColor: BACKGROUNDS[variant] }, style]}
    >
      {loading ? (
        <ActivityIndicator color={colors.text} />
      ) : (
        <Text style={styles.label} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
          {label}
        </Text>
      )}
    </Focusable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 48,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
  },
});
