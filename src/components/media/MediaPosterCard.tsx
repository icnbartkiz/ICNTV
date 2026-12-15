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
  /** 🔖 Dans « À regarder plus tard ». */
  watchLater?: boolean;
  progress?: number;
  /** Identité stable attendue (`useStableCallback`). */
  onOpen: (item: CatalogItem) => void;
  /** Appui long : menu rapide ❤️ / 🔖. Identité stable attendue. */
  onLongPress?: (item: CatalogItem) => void;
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
    watchLater,
    progress,
    onOpen,
    onLongPress,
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
          badge={favorite ? '❤️' : watchLater ? '🔖' : undefined}
          progress={progress}
          onPress={() => onOpen(item)}
          onLongPress={onLongPress ? () => onLongPress(item) : undefined}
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
    prev.watchLater === next.watchLater &&
    prev.progress === next.progress &&
    prev.onOpen === next.onOpen &&
    prev.onLongPress === next.onLongPress,
);

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
});
