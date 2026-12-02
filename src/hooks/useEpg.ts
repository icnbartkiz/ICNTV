import { useEffect, useState } from 'react';

import { getNowNext, getSchedule } from '@/services/epg/epgService';
import type { CatalogItem, EpgProgramme, Playlist } from '@/types/models';

export interface EpgState {
  programmes: EpgProgramme[];
  loading: boolean;
  error: string | null;
}

type Loader = (playlist: Playlist, item: CatalogItem) => Promise<EpgProgramme[]>;

function useEpgLoader(loader: Loader, playlist: Playlist | null, item: CatalogItem | null) {
  const key = playlist && item?.kind === 'live' ? `${playlist.id}:${item.id}` : null;
  const [state, setState] = useState<EpgState & { key: string | null }>({
    key: null,
    programmes: [],
    loading: false,
    error: null,
  });

  useEffect(() => {
    if (!key || !playlist || !item) return;
    let active = true;
    loader(playlist, item)
      .then((programmes) => active && setState({ key, programmes, loading: false, error: null }))
      .catch((e: unknown) => {
        if (active) {
          setState({
            key,
            programmes: [],
            loading: false,
            error: e instanceof Error ? e.message : 'EPG indisponible',
          });
        }
      });
    return () => {
      active = false;
    };
    // `item` et `playlist` sont identifiés par `key`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, loader]);

  // Tant que la réponse ne correspond pas à la chaîne demandée : état "chargement".
  if (!key) return { programmes: [], loading: false, error: null };
  if (state.key !== key) return { programmes: [], loading: true, error: null };
  return state;
}

/** Programme en cours + suivants (léger). */
export function useNowNext(playlist: Playlist | null, item: CatalogItem | null): EpgState {
  return useEpgLoader(getNowNext, playlist, item);
}

/** Grille détaillée de la chaîne. */
export function useSchedule(playlist: Playlist | null, item: CatalogItem | null): EpgState {
  return useEpgLoader(getSchedule, playlist, item);
}
