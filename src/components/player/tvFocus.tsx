import { useEffect, useRef, type RefObject } from 'react';
import { Pressable, StyleSheet, type HostInstance, type StyleProp, type ViewStyle } from 'react-native';

export type FocusTargetRef = RefObject<HostInstance | null>;

/**
 * Donne le focus D-Pad à une vue. Android TV : `requestTVFocus()` (commande
 * native toujours disponible avec react-native-tvos) ; sinon `focus()`.
 */
export function requestFocus(ref: FocusTargetRef) {
  const node = ref.current as unknown as { requestTVFocus?: () => void; focus?: () => void } | null;
  if (!node) return;
  if (typeof node.requestTVFocus === 'function') node.requestTVFocus();
  else node.focus?.();
}

/** Délai max entre la perte de focus de la cible et l'arrivée sur une sentinelle (appui ◀ / ▶). */
const FROM_TARGET_MS = 300;

/**
 * Focus TV à 3 zones : `[sentinelle ◀] [cible] [sentinelle ▶]`. Appuyer sur ◀ / ▶
 * depuis la cible y déplace le focus natif ; la sentinelle déclenche aussitôt le
 * saut puis rend le focus à la cible. Fonctionne même avec les télécommandes dont
 * les touches n'arrivent pas jusqu'à `useTVEventHandler`.
 *
 * Une sentinelle atteinte autrement (▲ depuis un bouton du bas) ne saute pas :
 * elle rend seulement le focus à la cible.
 */
export function useFocusSentinels(targetRef: FocusTargetRef, onSeek: (dir: 1 | -1) => void) {
  const lastTargetBlur = useRef(0);
  const onSeekRef = useRef(onSeek);
  useEffect(() => {
    onSeekRef.current = onSeek;
  });

  // Appelé uniquement depuis `onFocus` d'une sentinelle (jamais au rendu).
  const sentinelFocus = (dir: 1 | -1) => {
    const fromTarget = Date.now() - lastTargetBlur.current < FROM_TARGET_MS;
    if (fromTarget) onSeekRef.current(dir);
    // Focus rendu après la fin de la transition de focus en cours.
    setTimeout(() => requestFocus(targetRef), 0);
  };

  return {
    /** À brancher sur `onBlur` de la cible. */
    onTargetBlur: () => {
      lastTargetBlur.current = Date.now();
    },
    onLeftFocus: () => sentinelFocus(-1),
    onRightFocus: () => sentinelFocus(1),
  };
}

/** Sentinelle invisible mais focusable (taille non nulle, sinon Android l'ignore). */
export function FocusSentinel({ onFocus, style }: { onFocus: () => void; style?: StyleProp<ViewStyle> }) {
  return (
    <Pressable
      focusable
      onFocus={onFocus}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.sentinel, style]}
    />
  );
}

const styles = StyleSheet.create({
  sentinel: {
    width: 8,
    alignSelf: 'stretch',
    backgroundColor: 'transparent',
  },
});
