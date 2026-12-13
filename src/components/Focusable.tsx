import { useRef, useState, type ReactNode, type Ref } from 'react';
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  type PressableProps,
  type StyleProp,
  type HostInstance,
  type ViewStyle,
} from 'react-native';

import { colors } from '@/theme';

export interface FocusState {
  focused: boolean;
  pressed: boolean;
}

export interface FocusableProps extends Omit<PressableProps, 'style' | 'children'> {
  style?: StyleProp<ViewStyle>;
  /** Style ajouté quand l'élément a le focus D-Pad / clavier. */
  focusedStyle?: StyleProp<ViewStyle>;
  /** Zoom au focus (1 = aucun). */
  focusScale?: number;
  children: ReactNode | ((state: FocusState) => ReactNode);
  /** Vue native du Pressable (focus impératif TV : `requestTVFocus`). */
  ref?: Ref<HostInstance>;
}

/**
 * Brique de base de toute l'UI : élément pressable au doigt et focusable à la
 * télécommande (bordure lumineuse + zoom). Les événements de focus ne se
 * produisent qu'avec un D-Pad ou un clavier, donc aucun effet en tactile.
 */
/**
 * Propriétés de placement à reporter sur le Pressable extérieur : sans elles,
 * un `flex: 1` passé en style ne s'appliquait qu'à la vue intérieure et le
 * Pressable se rétractait à la largeur de son contenu (texte masqué en ligne).
 */
function outerLayout(style: StyleProp<ViewStyle>): ViewStyle | undefined {
  const flat = StyleSheet.flatten(style);
  if (!flat) return undefined;
  const { flex, flexGrow, flexShrink, flexBasis, alignSelf } = flat;
  if (flex === undefined && flexGrow === undefined && flexShrink === undefined && flexBasis === undefined && alignSelf === undefined) {
    return undefined;
  }
  return { flex, flexGrow, flexShrink, flexBasis, alignSelf, minWidth: 0 };
}

export function Focusable({
  style,
  focusedStyle,
  focusScale = 1.03,
  children,
  onFocus,
  onBlur,
  disabled,
  onPress,
  onLongPress,
  ...pressableProps
}: FocusableProps) {
  const [focused, setFocused] = useState(false);
  const scale = useRef(new Animated.Value(1)).current;

  // Zoom plafonné et animé côté natif (`useNativeDriver`) : aucun travail JS par frame au focus.
  const animate = (toValue: number) =>
    Animated.timing(scale, { toValue, duration: FOCUS_ANIM_MS, useNativeDriver: true }).start();

  return (
    <Pressable
      // Android TV : JAMAIS de `disabled` natif. Une vue focalisée qui devient désactivée
      // (chargement, bouton grisé après un clic) perd le focus, qu'Android renvoie au premier
      // élément de l'écran (« Accueil » du menu latéral). L'élément reste donc activable et
      // focusable ; les appuis sont simplement ignorés tant qu'il est « désactivé ».
      focusable={IS_TV || !disabled || focused}
      disabled={IS_TV ? false : disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      {...pressableProps}
      onPress={onPress ? (e) => !disabled && onPress(e) : undefined}
      onLongPress={onLongPress ? (e) => !disabled && onLongPress(e) : undefined}
      style={outerLayout(style)}
      onFocus={(e) => {
        setFocused(true);
        animate(Math.min(focusScale, MAX_FOCUS_SCALE));
        onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocused(false);
        animate(1);
        onBlur?.(e);
      }}
    >
      {({ pressed }) => (
        <Animated.View
          style={[
            styles.base,
            style,
            { transform: [{ scale }] },
            focused && styles.focused,
            focused && focusedStyle,
            pressed && styles.pressed,
            disabled && styles.disabled,
          ]}
        >
          {typeof children === 'function' ? children({ focused, pressed }) : children}
        </Animated.View>
      )}
    </Pressable>
  );
}

const IS_TV = Platform.isTV;
/** Zoom maximal au focus D-Pad (au-delà, recomposition coûteuse des voisins). */
const MAX_FOCUS_SCALE = 1.03;
const FOCUS_ANIM_MS = 120;

const styles = StyleSheet.create({
  base: {
    borderWidth: 2,
    borderColor: 'transparent',
  },
  // Bordure simple, sans ombre ni `elevation` (coûteuses à chaque changement de focus sur Android).
  focused: {
    borderColor: colors.focus,
  },
  pressed: {
    opacity: 0.8,
  },
  disabled: {
    opacity: 0.4,
  },
});
