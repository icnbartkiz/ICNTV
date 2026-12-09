/**
 * Réglages de virtualisation communs aux grilles et rangées (catalogue,
 * recherche, favoris, accueil) : peu de cartes montées, rendu par petits lots,
 * vues hors écran détachées. À combiner avec `getItemLayout` quand la taille
 * des cartes est fixe.
 */
export const LIST_PERFORMANCE = {
  removeClippedSubviews: true,
  initialNumToRender: 10,
  maxToRenderPerBatch: 8,
  windowSize: 5,
  updateCellsBatchingPeriod: 50,
} as const;
