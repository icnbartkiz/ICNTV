import { storageKeys } from './keys';
import { readJson, updateJson } from './jsonStore';
import type { Category } from '@/types/models';
import { isAdultCategoryName } from '@/utils/adultContent';

/**
 * Choix explicites de l'utilisateur, par catégorie (`true` = verrouillée, `false` = déverrouillée).
 * Sans choix explicite, une catégorie détectée comme adulte est verrouillée par défaut.
 */
export type CategoryLockOverrides = Record<string, boolean>;

export const categoryLockKey = (category: Pick<Category, 'kind' | 'id'>) =>
  `${category.kind}:${category.id}`;

export function getCategoryLocks(
  profileId: string,
  playlistId: string,
): Promise<CategoryLockOverrides> {
  return readJson<CategoryLockOverrides>(storageKeys.categoryLocks(profileId, playlistId), {});
}

export function setCategoryLocked(
  profileId: string,
  playlistId: string,
  category: Category,
  locked: boolean,
): Promise<CategoryLockOverrides> {
  return updateJson<CategoryLockOverrides>(
    storageKeys.categoryLocks(profileId, playlistId),
    {},
    (overrides) => ({ ...overrides, [categoryLockKey(category)]: locked }),
  );
}

export interface CategoryLockState {
  locked: boolean;
  /** Verrou proposé automatiquement (mot-clé adulte), sans choix explicite. */
  autoDetected: boolean;
}

export function getCategoryLockState(
  category: Category,
  overrides: CategoryLockOverrides,
): CategoryLockState {
  const explicit = overrides[categoryLockKey(category)];
  if (explicit !== undefined) return { locked: explicit, autoDetected: false };
  const adult = isAdultCategoryName(category.name);
  return { locked: adult, autoDetected: adult };
}
