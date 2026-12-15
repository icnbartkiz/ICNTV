import { Button } from '@/components/Button';
import { showToast } from '@/components/ui/Toast';
import {
  listItemKey,
  toggleFavorite,
  toggleWatchLater,
  useIsFavorite,
  useIsWatchLater,
  type ListEntryInput,
} from '@/store/userListsStore';

/** ❤️ Bascule le favori et affiche un toast discret. */
export function toggleFavoriteWithToast(entry: ListEntryInput) {
  const added = toggleFavorite(entry);
  showToast(added ? '❤️ Ajouté à vos favoris' : '💔 Retiré de vos favoris');
  return added;
}

/** 🔖 Bascule « À regarder plus tard » et affiche un toast discret. */
export function toggleWatchLaterWithToast(entry: ListEntryInput) {
  const added = toggleWatchLater(entry);
  showToast(added ? '🔖 Ajouté à « À regarder plus tard »' : 'Retiré de « À regarder plus tard »');
  return added;
}

/**
 * Boutons « ❤️ Favoris » et « 🔖 À regarder plus tard » des fiches Film et
 * Série. Jamais `disabled` (focus D-Pad conservé) ; l'état change
 * instantanément (sélecteurs atomiques du store de listes).
 */
export function UserListButtons({ entry, watchLater = true }: { entry: ListEntryInput; watchLater?: boolean }) {
  const key = listItemKey(entry.playlistId, entry.item.kind, entry.item.id);
  const favorite = useIsFavorite(key);
  const later = useIsWatchLater(key);
  return (
    <>
      <Button
        label={favorite ? '❤️ Dans mes favoris' : '❤️ Favoris'}
        variant={favorite ? 'primary' : 'secondary'}
        onPress={() => toggleFavoriteWithToast(entry)}
      />
      {watchLater ? (
        <Button
          label={later ? '🔖 À voir plus tard' : '🔖 À regarder plus tard'}
          variant={later ? 'primary' : 'secondary'}
          onPress={() => toggleWatchLaterWithToast(entry)}
        />
      ) : null}
    </>
  );
}
