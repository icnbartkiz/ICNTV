import { createContext, useCallback, useContext, useMemo, useRef, type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type HostInstance,
  type ScrollViewInstance,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

/** Marge laissée au-dessus du champ ramené à l'écran. */
const FOCUS_MARGIN = 96;
/** Laisse le clavier s'ouvrir (et la vue se redimensionner) avant de mesurer. */
const SCROLL_DELAY_MS = Platform.OS === 'ios' ? 50 : 250;

/** Ramène un champ au-dessus du clavier (fourni par le `KeyboardSafeContainer` parent). */
const KeyboardScrollContext = createContext<((field: HostInstance | null) => void) | null>(null);

export const useKeyboardScroll = () => useContext(KeyboardScrollContext);

interface KeyboardSafeContainerProps {
  children: ReactNode;
  /** `false` : pas de ScrollView (l'écran gère son propre défilement, ex. liste de résultats). */
  scroll?: boolean;
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
}

/**
 * Mobile : remonte le contenu au-dessus du clavier (`KeyboardAvoidingView`) dans
 * une `ScrollView` qui garde les appuis (`keyboardShouldPersistTaps="handled"`)
 * et fait défiler jusqu'au champ qui reçoit le focus (via `TextField`).
 * TV : aucun effet (clavier plein écran du système).
 */
export function KeyboardSafeContainer({ children, scroll = true, style, contentContainerStyle }: KeyboardSafeContainerProps) {
  const scrollRef = useRef<ScrollViewInstance>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scrollToField = useCallback((field: HostInstance | null) => {
    const list = scrollRef.current;
    if (!field || !list) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const inner = list.getInnerViewRef();
      if (!inner) return;
      try {
        field.measureLayout(inner, (_x, y) => {
          list.scrollTo({ y: Math.max(0, y - FOCUS_MARGIN), animated: true });
        });
      } catch {
        // champ démonté entre-temps
      }
    }, SCROLL_DELAY_MS);
  }, []);

  const contextValue = useMemo(() => (scroll ? scrollToField : null), [scroll, scrollToField]);

  if (Platform.isTV) {
    return scroll ? (
      <ScrollView style={style} contentContainerStyle={contentContainerStyle} keyboardShouldPersistTaps="handled">
        {children}
      </ScrollView>
    ) : (
      <View style={[styles.flex, style]}>{children}</View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={[styles.flex, style]}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 88 : 24}
    >
      <KeyboardScrollContext.Provider value={contextValue}>
        {scroll ? (
          <ScrollView
            ref={scrollRef}
            style={styles.flex}
            contentContainerStyle={contentContainerStyle}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          >
            {children}
          </ScrollView>
        ) : (
          <View style={[styles.flex, contentContainerStyle]}>
            {children}
          </View>
        )}
      </KeyboardScrollContext.Provider>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
});
