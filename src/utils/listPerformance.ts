import { Platform } from 'react-native';

/**
 * Réglages de virtualisation communs aux grilles et rangées (catalogue,
 * recherche, favoris, accueil) : 12 éléments au premier rendu, puis lots de 8,
 * fenêtre de 5 écrans ; vues hors écran détachées sur Android (iOS : source
 * connue de cellules blanches). À combiner avec `getItemLayout` quand la
 * taille des cartes est fixe (aucune mesure pendant le défilement D-Pad).
 */
export const LIST_PERFORMANCE = {
  removeClippedSubviews: Platform.OS === 'android',
  initialNumToRender: 12,
  maxToRenderPerBatch: 8,
  windowSize: 5,
  updateCellsBatchingPeriod: 50,
} as const;

/**
 * Grille `numColumns` : FlatList compte alors des LIGNES. Convertit les
 * réglages (exprimés en cartes) pour garder ~12 cartes au premier rendu et
 * des lots de ~8 cartes, au lieu de 12 lignes × 7 colonnes.
 */
export function gridPerformance(columns: number) {
  const cols = Math.max(1, columns);
  return {
    ...LIST_PERFORMANCE,
    initialNumToRender: Math.max(2, Math.ceil(LIST_PERFORMANCE.initialNumToRender / cols)),
    maxToRenderPerBatch: Math.max(1, Math.ceil(LIST_PERFORMANCE.maxToRenderPerBatch / cols)),
  };
}
