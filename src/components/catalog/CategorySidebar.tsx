import { memo, useCallback } from 'react';
import { FlatList, StyleSheet, Text, type ListRenderItem } from 'react-native';

import { Focusable } from '@/components/Focusable';
import { colors } from '@/theme';
import type { Category } from '@/types/models';
import { LIST_PERFORMANCE } from '@/utils/listPerformance';

/** Hauteur fixe d'une ligne de catégorie (TV) : `getItemLayout` sans mesure. */
export const CATEGORY_ROW_HEIGHT = 42;
const CATEGORY_ROW_GAP = 5;

interface CategoryItemProps {
  category: Category;
  index: number;
  horizontal: boolean;
  active: boolean;
  locked: boolean;
  preferredFocus: boolean;
  onSelect: (category: Category) => void;
  onLongPress?: (category: Category) => void;
}

/** Ligne de catégorie : redessinée uniquement si son état (actif, verrou) change. */
const CategoryItem = memo(function CategoryItem({
  category,
  horizontal,
  active,
  locked,
  preferredFocus,
  onSelect,
  onLongPress,
}: CategoryItemProps) {
  return (
    <Focusable
      onPress={() => onSelect(category)}
      onLongPress={onLongPress ? () => onLongPress(category) : undefined}
      hasTVPreferredFocus={preferredFocus}
      focusScale={1.03}
      accessibilityState={{ selected: active }}
      accessibilityLabel={`${category.name}${locked ? ', verrouillée' : ''}`}
      style={[horizontal ? styles.chip : styles.row, active && styles.active]}
    >
      <Text style={styles.text} numberOfLines={1}>
        {locked ? '🔒 ' : ''}
        {category.name}
      </Text>
    </Focusable>
  );
});

export interface CategorySidebarProps {
  categories: Category[];
  selectedId: string | null;
  /** Identifiants des catégories verrouillées (comparés par valeur). */
  lockedIds: ReadonlySet<string>;
  /** Clé stable de `lockedIds` (ex. ids triés joints) : seul critère de re-rendu du verrou. */
  lockKey: string;
  /** Rail vertical (TV) ou chips horizontales (mobile). */
  horizontal: boolean;
  /** Index de la ligne qui reçoit le focus TV initial (-1 : aucune). */
  preferredFocusIndex?: number;
  onSelect: (category: Category) => void;
  /** Appui long (code PIN) ; non proposé pour `noLongPressId` (« Tout »). */
  onLongPress?: (category: Category) => void;
  noLongPressId?: string;
}

/**
 * Liste des catégories (rail TV ou chips mobile), isolée de la grille : la
 * frappe dans la recherche, un tri ou un changement de favoris ne la redessine
 * pas. Rail TV à hauteur fixe (`getItemLayout`).
 */
export const CategorySidebar = memo(
  function CategorySidebar({
    categories,
    selectedId,
    lockedIds,
    horizontal,
    preferredFocusIndex = -1,
    onSelect,
    onLongPress,
    noLongPressId,
  }: CategorySidebarProps) {
    const renderItem: ListRenderItem<Category> = useCallback(
      ({ item, index }) => (
        <CategoryItem
          category={item}
          index={index}
          horizontal={horizontal}
          active={item.id === selectedId}
          locked={lockedIds.has(item.id)}
          preferredFocus={index === preferredFocusIndex}
          onSelect={onSelect}
          onLongPress={item.id === noLongPressId ? undefined : onLongPress}
        />
      ),
      [horizontal, selectedId, lockedIds, preferredFocusIndex, onSelect, onLongPress, noLongPressId],
    );

    if (horizontal) {
      return (
        <FlatList
          horizontal
          data={categories}
          keyExtractor={keyOf}
          extraData={renderItem}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chips}
          style={styles.chipsList}
          {...LIST_PERFORMANCE}
          renderItem={renderItem}
        />
      );
    }
    return (
      <FlatList
        data={categories}
        keyExtractor={keyOf}
        extraData={renderItem}
        getItemLayout={getRowLayout}
        {...LIST_PERFORMANCE}
        renderItem={renderItem}
      />
    );
  },
  (prev, next) =>
    prev.categories === next.categories &&
    prev.selectedId === next.selectedId &&
    prev.lockKey === next.lockKey &&
    prev.horizontal === next.horizontal &&
    prev.preferredFocusIndex === next.preferredFocusIndex &&
    prev.noLongPressId === next.noLongPressId &&
    !prev.onLongPress === !next.onLongPress,
);

const keyOf = (c: Category) => c.id;
const getRowLayout = (_: ArrayLike<Category> | null | undefined, index: number) => ({
  length: CATEGORY_ROW_HEIGHT + CATEGORY_ROW_GAP,
  offset: (CATEGORY_ROW_HEIGHT + CATEGORY_ROW_GAP) * index,
  index,
});

const styles = StyleSheet.create({
  row: {
    height: CATEGORY_ROW_HEIGHT,
    marginBottom: CATEGORY_ROW_GAP,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: colors.surface,
  },
  chipsList: {
    flexGrow: 0,
  },
  chips: {
    gap: 8,
    paddingVertical: 4,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.surface,
  },
  active: {
    backgroundColor: colors.primary,
  },
  text: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
});
