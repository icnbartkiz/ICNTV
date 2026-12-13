import { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { FocusableCard } from '@/components/FocusableCard';
import { colors } from '@/theme';
import type { CatalogItem } from '@/types/models';

export interface MediaPosterCardProps {
  item: CatalogItem;
  width: number;
  height: number;
  marginBottom: number;
  isTV: boolean;
  rating?: number;
  /** Ligne sous le titre (année) ; `undefined` : pas de seconde ligne. */
  subtitle?: string;
  favorite: boolean;
  progress?: number;
  /** Identité stable attendue (`useStableCallback`). */
  onOpen: (item: CatalogItem) => void;
}

/**
 * Affiche d'une grille Films / Séries. `React.memo` compare l'identifiant et
 * les seules données affichées : un tri, une frappe dans la recherche ou un
 * déplacement du focus D-Pad ne redessine que les cartes réellement modifiées
 * (l'état « focus » est interne à `FocusableCard`).
 */
export const MediaPosterCard = memo(
  function MediaPosterCard({
    item,
    width,
    height,
    marginBottom,
    isTV,
    rating,
    subtitle,
    favorite,
    progress,
    onOpen,
  }: MediaPosterCardProps) {
    return (
      <View style={{ width, height, marginBottom }}>
        <FocusableCard
          variant="poster"
          isTV={isTV}
          title={item.name}
          imageUri={item.logo}
          imageSize="poster"
          color={colors.surfaceAlt}
          rating={rating}
          titleBelow
          subtitle={subtitle}
          badge={favorite ? '⭐' : undefined}
          progress={progress}
          onPress={() => onOpen(item)}
          style={styles.fill}
        />
      </View>
    );
  },
  (prev, next) =>
    prev.item.id === next.item.id &&
    prev.item.name === next.item.name &&
    prev.item.logo === next.item.logo &&
    prev.width === next.width &&
    prev.height === next.height &&
    prev.marginBottom === next.marginBottom &&
    prev.isTV === next.isTV &&
    prev.rating === next.rating &&
    prev.subtitle === next.subtitle &&
    prev.favorite === next.favorite &&
    prev.progress === next.progress &&
    prev.onOpen === next.onOpen,
);

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
});
