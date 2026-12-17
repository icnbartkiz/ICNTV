import { useCallback, useEffect, useMemo, useState } from 'react';
import { useFocusEffect } from 'expo-router';

import {
  bestReleases,
  continueWatching,
  getDetails,
  getTrending,
  latestAdded,
  liveShortcuts,
  loadDiscoveryCatalog,
  myList,
  pickHero,
  pickSeed,
  similarTo,
  trendingOf,
  withDetails,
  type DiscoveryCatalog,
  type DiscoveryItem,
} from '@/services/discovery';
import { onSyncApplied } from '@/services/sync/syncEngine';
import { listHistory } from '@/storage/libraryRepository';
import { useFavorites, useWatchLater } from '@/store/userListsStore';
import { removeFromRecentHistory, removeFromWatchHistory } from '@/store/watchHistoryStore';
import { getProgressMap, type ProgressMap } from '@/storage/progressRepository';
import type { LibraryItem } from '@/types/models';

interface Library {
  history: LibraryItem[];
  progress: ProgressMap;
}

/**
 * Données de l'accueil « À la une ». Le catalogue (playlists, verrous) et la
 * bibliothèque (favoris, historique, progression) sont relus à chaque retour
 * sur l'écran ; les index des playlists restent en cache pour la session.
 */
export function useHomeFeed(profileId: string) {
  const [catalog, setCatalog] = useState<DiscoveryCatalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stored, setStored] = useState<Library>({ history: [], progress: {} });
  // ❤️ / 🔖 : store de listes (mis à jour instantanément, et par la synchro du foyer).
  const favorites = useFavorites();
  const watchLater = useWatchLater();
  const library = useMemo(() => ({ ...stored, favorites, watchLater }), [stored, favorites, watchLater]);
  const [trending, setTrending] = useState<DiscoveryItem[]>([]);
  const [heroDetails, setHeroDetails] = useState<Record<string, DiscoveryItem>>({});
  const [similar, setSimilar] = useState<{ seedKey: string; items: DiscoveryItem[] } | null>(null);

  const reloadLibrary = useCallback(async () => {
    const [history, progress] = await Promise.all([listHistory(profileId), getProgressMap(profileId)]);
    setStored({ history, progress });
  }, [profileId]);

  /** Cartes retirées (« Reprendre la lecture », « Chaînes favorites ») : masquées aussitôt, avant l'écriture disque. */
  const [hiddenKeys, setHiddenKeys] = useState<ReadonlySet<string>>(() => new Set());
  const hide = useCallback((key: string) => setHiddenKeys((prev) => new Set(prev).add(key)), []);

  /** ⏯ Retire de « Reprendre la lecture » (local + `watch_history`, sans retour à la synchro suivante). */
  const removeContinue = useCallback(
    (key: string) => {
      hide(key);
      void removeFromWatchHistory(profileId, key).then(reloadLibrary, reloadLibrary);
    },
    [profileId, hide, reloadLibrary],
  );

  /** 🕘 Retire une chaîne récente de l'historique. */
  const removeRecent = useCallback(
    (key: string) => {
      hide(key);
      void removeFromRecentHistory(profileId, key).then(reloadLibrary, reloadLibrary);
    },
    [profileId, hide, reloadLibrary],
  );

  // « Reprendre la lecture » et Ma Liste mis à jour dès qu'un autre appareil a synchronisé.
  useEffect(
    () => onSyncApplied(({ library, progress }) => (library || progress) && void reloadLibrary()),
    [reloadLibrary],
  );

  useFocusEffect(
    useCallback(() => {
      let active = true;
      void reloadLibrary();
      loadDiscoveryCatalog(profileId)
        .then((c) => {
          if (!active) return;
          // Même contenu et mêmes verrous : on garde l'objet (pas de recalcul des lignes).
          setCatalog((prev) => (prev?.signature === c.signature ? prev : c));
          setError(null);
        })
        .catch((e: unknown) => active && setError(e instanceof Error ? e.message : 'Chargement impossible'));
      return () => {
        active = false;
      };
    }, [profileId, reloadLibrary]),
  );

  // Tendances TMDB croisées avec le catalogue (cache TMDB de 6 h).
  useEffect(() => {
    if (!catalog) return;
    let active = true;
    void getTrending(catalog)
      .catch(() => [] as DiscoveryItem[])
      .then((t) => active && setTrending(t));
    return () => {
      active = false;
    };
  }, [catalog]);

  const hero = useMemo(() => (catalog ? pickHero(catalog, trending) : []), [catalog, trending]);

  // Fiches des slides du hero (backdrop HD, synopsis, durée, genres).
  useEffect(() => {
    let active = true;
    for (const slide of hero) {
      void getDetails(slide)
        .then((d) => active && setHeroDetails((prev) => ({ ...prev, [slide.key]: withDetails(slide, d) })))
        .catch(() => undefined);
    }
    return () => {
      active = false;
    };
  }, [hero]);

  const seed = useMemo(
    () => (catalog ? pickSeed(catalog, library.history, library.favorites) : null),
    [catalog, library.history, library.favorites],
  );

  useEffect(() => {
    if (!catalog || !seed) return;
    let active = true;
    void similarTo(catalog, seed, library.progress)
      .then((items) => active && setSimilar({ seedKey: seed.key, items }))
      .catch(() => undefined);
    return () => {
      active = false;
    };
    // La progression n'influe qu'à la marge : pas de recalcul à chaque retour.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, seed?.key]);

  const rows = useMemo(() => {
    if (!catalog) return null;
    return {
      continueItems: continueWatching(catalog, library.progress).filter((c) => !hiddenKeys.has(c.key)),
      live: liveShortcuts(catalog, library.favorites, library.history).filter((s) => !hiddenKeys.has(s.key)),
      myList: myList(catalog, library.favorites),
      // 🔖 « À regarder plus tard » : mêmes règles que Ma Liste (titres présents et autorisés).
      watchLater: myList(catalog, library.watchLater),
      // Films et séries ne sont jamais mélangés dans une même ligne.
      trendingMovies: trendingOf(trending, 'vod'),
      trendingSeries: trendingOf(trending, 'series'),
      // Sans TMDB : les mieux notés de chaque type à la place des tendances.
      topMovies: bestReleases(catalog, [], 'vod'),
      topSeries: bestReleases(catalog, [], 'series'),
      latestMovies: latestAdded(catalog, undefined, 'vod'),
      latestSeries: latestAdded(catalog, undefined, 'series'),
    };
  }, [catalog, library, trending, hiddenKeys]);

  return {
    catalog,
    error,
    loading: catalog === null && !error,
    trending,
    hero: hero.map((h) => heroDetails[h.key] ?? h),
    rows,
    seed,
    similar: seed && similar?.seedKey === seed.key ? similar.items : [],
    library,
    reloadLibrary,
    removeContinue,
    removeRecent,
    /** Masque une carte de la ligne (favori retiré : elle ne redevient pas « Récent » sous le focus). */
    hide,
  };
}
