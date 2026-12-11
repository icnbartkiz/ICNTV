import { useRef, useState, type Ref } from 'react';
import {
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputInstance,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';

import { useKeyboardScroll } from '@/components/ui/KeyboardSafeContainer';
import { colors } from '@/theme';

export interface TextFieldProps extends TextInputProps {
  label: string;
  /** Style du conteneur (largeur, flex…). */
  containerStyle?: StyleProp<ViewStyle>;
  error?: string;
  /** Accès au champ natif (focus impératif : dictée vocale…). */
  ref?: Ref<TextInputInstance>;
}

/** Champ texte avec libellé et bordure de focus (D-Pad ou tactile). */
export function TextField({ label, error, style, containerStyle, onFocus, onBlur, ref, ...props }: TextFieldProps) {
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<TextInputInstance>(null);
  // Dans un KeyboardSafeContainer : le champ est ramené au-dessus du clavier au focus.
  const scrollToField = useKeyboardScroll();
  return (
    <View style={[styles.wrapper, containerStyle]}>
      {label ? <Text style={styles.label}>{label}</Text> : null}
      <TextInput
        ref={(node) => {
          inputRef.current = node;
          if (typeof ref === 'function') ref(node);
          else if (ref) ref.current = node;
        }}
        placeholderTextColor={colors.textMuted}
        autoCorrect={false}
        {...props}
        onFocus={(e) => {
          setFocused(true);
          scrollToField?.(inputRef.current);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          onBlur?.(e);
        }}
        style={[
          styles.input,
          focused && styles.inputFocused,
          !!error && styles.inputError,
          style,
        ]}
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    gap: 6,
  },
  label: {
    color: colors.textMuted,
    fontSize: 14,
    fontWeight: '600',
  },
  input: {
    backgroundColor: colors.surfaceAlt,
    color: colors.text,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: colors.border,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
  },
  inputFocused: {
    borderColor: colors.focus,
  },
  inputError: {
    borderColor: colors.danger,
  },
  error: {
    color: colors.danger,
    fontSize: 13,
  },
});
