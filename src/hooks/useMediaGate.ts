import { useEffect, useState } from 'react';


import { useActiveProfile } from '@/context/ProfileContext';
import { useParentalControl } from './useParentalControl';
import type { usePinPrompt } from './usePinPrompt';
import { getCategories } from '@/services/catalog';
import { getPlaylist } from '@/storage/playlistRepository';
import type { Category, ContentKind, Playlist } from '@/types/models';
import { goBack } from '@/utils/navigation';

type AskPin = ReturnType<typeof usePinPrompt>['askPin'];

/**
 * Charge la playlist et applique le contrôle parental de la catégorie d'origine
 * avant d'afficher une fiche (les routes peuvent être ouvertes par lien ou
 * depuis une page acteur). Le nom de catégorie, nécessaire à la détection
 * automatique « adulte », est retrouvé s'il n'a pas été transmis.
 */
export function useMediaGate(
  playlistId: string,
  kind: ContentKind,
  categoryId: string,
  categoryName: string | undefined,
  askPin: AskPin,
) {
  const profile = useActiveProfile();
  const parental = useParentalControl(playlistId, askPin);
  const [state, setState] = useState<{ playlist: Playlist; category: Category } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      const playlist = await getPlaylist(profile.id, playlistId);
      if (!playlist) throw new Error('Playlist introuvable.');
      let name = categoryName;
      if (!name && categoryId) {
        const categories = await getCategories(playlist, kind).catch(() => []);
        name = categories.find((c) => c.id === categoryId)?.name;
      }
      const category: Category = { id: categoryId, kind, name: name ?? '' };
      if (categoryId && !(await parental.requestAccess(category))) {
        goBack();
        return;
      }
      if (active) setState({ playlist, category });
    })().catch((e: unknown) => active && setError(e instanceof Error ? e.message : 'Erreur'));
    return () => {
      active = false;
    };
    // Une seule vérification par ouverture de fiche.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playlistId, categoryId]);

  return { playlist: state?.playlist ?? null, category: state?.category ?? null, error };
}
