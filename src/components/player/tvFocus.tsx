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

export type FocusDirection = 'up' | 'down' | 'left' | 'right';

/**
 * Focus TV par sentinelles : `[sentinelle ◀] [cible] [sentinelle ▶]` (et ▲ / ▼
 * au-dessus / en dessous si besoin). Appuyer sur une flèche depuis la cible y
 * déplace le focus natif ; la sentinelle déclenche aussitôt l'action puis rend le
 * focus à la cible. Fonctionne même avec les télécommandes dont les touches
 * n'arrivent pas jusqu'à `useTVEventHandler`.
 *
 * Une sentinelle atteinte autrement (▲ depuis un bouton du bas) ne déclenche
 * rien : elle rend seulement le focus à la cible.
 */
export function useDirectionalSentinels(targetRef: FocusTargetRef, onMove: (direction: FocusDirection) => void) {
  const lastTargetBlur = useRef(0);
  const onMoveRef = useRef(onMove);
  useEffect(() => {
    onMoveRef.current = onMove;
  });

  // Appelé uniquement depuis `onFocus` d'une sentinelle (jamais au rendu).
  const sentinelFocus = (direction: FocusDirection) => {
    const fromTarget = Date.now() - lastTargetBlur.current < FROM_TARGET_MS;
    if (fromTarget) onMoveRef.current(direction);
    // Focus rendu après la fin de la transition de focus en cours.
    setTimeout(() => requestFocus(targetRef), 0);
  };

  return {
    /** À brancher sur `onBlur` de la cible. */
    onTargetBlur: () => {
      lastTargetBlur.current = Date.now();
    },
    onUpFocus: () => sentinelFocus('up'),
    onDownFocus: () => sentinelFocus('down'),
    onLeftFocus: () => sentinelFocus('left'),
    onRightFocus: () => sentinelFocus('right'),
  };
}

/** Focus TV à 3 zones `[◀] [cible] [▶]` pour le seek : ◀ = -1, ▶ = 1. */
export function useFocusSentinels(targetRef: FocusTargetRef, onSeek: (dir: 1 | -1) => void) {
  return useDirectionalSentinels(targetRef, (direction) => {
    if (direction === 'left') onSeek(-1);
    else if (direction === 'right') onSeek(1);
  });
}

/**
 * Sentinelle invisible mais focusable (taille non nulle, sinon Android l'ignore).
 * `horizontal` : bande de 8 px en hauteur sur toute la largeur (sentinelles ▲ / ▼).
 */
export function FocusSentinel({
  onFocus,
  horizontal,
  style,
}: {
  onFocus: () => void;
  horizontal?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      focusable
      onFocus={onFocus}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[horizontal ? styles.sentinelHorizontal : styles.sentinel, style]}
    />
  );
}

const styles = StyleSheet.create({
  sentinel: {
    width: 8,
    alignSelf: 'stretch',
    backgroundColor: 'transparent',
  },
  sentinelHorizontal: {
    height: 8,
    alignSelf: 'stretch',
    backgroundColor: 'transparent',
  },
});
