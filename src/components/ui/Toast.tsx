import { useEffect, useState } from 'react';
import { Animated, Platform, StyleSheet, Text } from 'react-native';

import { createStore, useStore } from '@/store/createStore';
import { colors } from '@/theme';

const TOAST_MS = 1800;

interface ToastState {
  id: number;
  message: string | null;
}

const toastStore = createStore<ToastState>({ id: 0, message: null });
let hideTimer: ReturnType<typeof setTimeout> | null = null;

/** Message discret en bas de l'écran (« ❤️ Ajouté aux favoris »), masqué après ~2 s. */
export function showToast(message: string) {
  if (hideTimer) clearTimeout(hideTimer);
  toastStore.setState((s) => ({ id: s.id + 1, message }));
  hideTimer = setTimeout(() => {
    hideTimer = null;
    toastStore.setState({ message: null });
  }, TOAST_MS);
}

const selectToast = (s: ToastState) => s;

/**
 * Affichage des toasts, à monter une fois (layout principal). Jamais focusable
 * ni touchable (`pointerEvents="none"`) : le focus D-Pad n'est pas perturbé.
 */
export function ToastHost({ bottomOffset = 24 }: { bottomOffset?: number }) {
  const { id, message } = useStore(toastStore, selectToast);
  const [opacity] = useState(() => new Animated.Value(0));

  useEffect(() => {
    Animated.timing(opacity, { toValue: message ? 1 : 0, duration: 160, useNativeDriver: true }).start();
  }, [id, message, opacity]);

  return (
    <Animated.View
      pointerEvents="none"
      accessibilityLiveRegion="polite"
      style={[styles.toast, Platform.isTV && styles.toastTV, { bottom: bottomOffset, opacity }]}
    >
      {message ? <Text style={[styles.text, Platform.isTV && styles.textTV]}>{message}</Text> : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  toast: {
    position: 'absolute',
    alignSelf: 'center',
    maxWidth: '86%',
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: 'rgba(17,24,39,0.94)',
    borderWidth: 1,
    borderColor: colors.border,
  },
  toastTV: {
    paddingHorizontal: 26,
    paddingVertical: 14,
  },
  text: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'center',
  },
  textTV: {
    fontSize: 20,
  },
});
