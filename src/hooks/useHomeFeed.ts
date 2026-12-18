import { useCallback, useEffect, useMemo, useState } from 'react';
import { useFocusEffect } from 'expo-router';

import {
  bestReleases,
  continueWatching,
  fetchTrendingList,
  getDetails,
  latestAdded,
  liveShortcuts,
  loadDiscoveryCatalog,
  matchTrending,
  myList,
  pickHero,
  pickSeed,
  similarTo,
  trendingOf,
  withDetails,
  type DiscoveryCatalog,
  type DiscoveryItem,
} from '@/services/discovery';
import type { TmdbListItem } from '@/services/metadata/tmdb';
import { onSyncApplied } from '@/services/sync/syncEngine';
import { loadHomeSnapshot, saveHomeSnapshot, type HomeRows, type HomeSnapshot } from '@/storage/homeSnapshotRepository';
import { listHistory } from '@/storage/libraryRepository';
import { useFavorites, useWatchLater } from '@/store/userListsStore';
import { removeFromRecentHistory, removeFromWatchHistory } from '@/store/watchHistoryStore';
import { getProgressMap, type ProgressMap } from '@/storage/progressRepository';
import type { LibraryItem } from '@/types/models';

/** Catalogue prêt mais TMDB muet : au-delà, l'accueil s'affiche sans attendre les tendances. */
const TRENDING_GRACE_MS = 2500;
/** Sauvegarde du cache instantané, une fois l'accueil stabilisé (fiches du hero comprises). */
const SNAPSHOT_SAVE_DELAY_MS = 2000;

interface Library {
  history: LibraryItem[];
  progress: ProgressMap;
}

/**
 * Données de l'accueil « À la une ». Le catalogue (playlists, verrous) et la
 * bibliothèque (favoris, historique, progression) sont relus à chaque retour
 * sur l'écran ; les index des playlists restent en cache pour la session.
 *
 * Démarrage sans écran vide : le dernier accueil mémorisé (`homeSnapshot`) est
 * affiché aussitôt, puis remplacé EN UNE SEULE FOIS par les données fraîches
 * quand toutes les playlists sont chargées et les tendances TMDB croisées.
 */
export function useHomeFeed(profileId: string) {
  const [catalog, setCatalog] = useState<DiscoveryCatalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stored, setStored] = useState<Library>({ history: [], progress: {} });
  // ❤️ / 🔖 : store de listes (mis à jour instantanément, et par la synchro du foyer).
  const favorites = useFavorites();
  const watchLater = useWatchLater();
  const library = useMemo(() => ({ ...stored, favorites, watchLater }), [stored, favorites, watchLater]);
  /** Tendances TMDB brutes (`null` : en attente), croisées avec le catalogue par `useMemo`. */
  const [tmdbTrending, setTmdbTrending] = useState<TmdbListItem[] | null>(null);
  const [trendingTimedOut, setTrendingTimedOut] = useState(false);
  const [progress, setProgress] = useState<{ ready: number; total: number } | null>(null);
  /** Dernier accueil mémorisé (`undefined` : lecture en cours, `null` : aucun). */
  const [snapshot, setSnapshot] = useState<HomeSnapshot | null | undefined>(undefined);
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

  // Cache instantané : relu une fois par profil, avant tout chargement réseau.
  useEffect(() => {
    let active = true;
    void loadHomeSnapshot(profileId).then((s) => active && setSnapshot(s));
    return () => {
      active = false;
    };
  }, [profileId]);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      void reloadLibrary();
      // Liste TMDB indépendante du catalogue (cache TMDB de 6 h) : même objet si inchangée.
      void fetchTrendingList()
        .catch(() => [] as TmdbListItem[])
        .then((list) => {
          if (!active) return;
          const ids = (l: TmdbListItem[]) => l.map((t) => `${t.media_type}:${t.id}`).join(',');
          setTmdbTrending((prev) => (prev && ids(prev) === ids(list) ? prev : list));
        });
      loadDiscoveryCatalog(profileId, (ready, total) => active && setProgress({ ready, total }))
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

  // Fusion de TOUTES les playlists en un seul passage (aucun remplacement visuel successif).
  const trending = useMemo(
    () => (catalog && tmdbTrending ? matchTrending(catalog, tmdbTrending) : []),
    [catalog, tmdbTrending],
  );

  // TMDB lent : passé un court délai après le catalogue, l'accueil s'affiche sans lui.
  useEffect(() => {
    if (!catalog || tmdbTrending || trendingTimedOut) return;
    const timer = setTimeout(() => setTrendingTimedOut(true), TRENDING_GRACE_MS);
    return () => clearTimeout(timer);
  }, [catalog, tmdbTrending, trendingTimedOut]);

  /** Données fraîches prêtes : catalogue chargé ET tendances connues (ou abandonnées). */
  const fresh = catalog !== null && (catalog.items.length === 0 || tmdbTrending !== null || trendingTimedOut);

  const hero = useMemo(() => (catalog && fresh ? pickHero(catalog, trending) : []), [catalog, fresh, trending]);
  const heroSource: 'trending' | 'latest' = trending.filter((t) => t.backdrop).length >= 3 ? 'trending' : 'latest';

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

  const freshRows = useMemo((): HomeRows | null => {
    if (!catalog || !fresh) return null;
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
  }, [catalog, fresh, library, trending, hiddenKeys]);

  // Slide déjà en cache : sa version complète (backdrop HD, synopsis) en attendant la fiche, sans clignotement.
  const freshHero = useMemo(() => {
    const cached = new Map((snapshot?.hero ?? []).map((h) => [h.key, h]));
    return hero.map((h) => heroDetails[h.key] ?? (cached.has(h.key) ? { ...h, ...cached.get(h.key), moods: h.moods, castKeys: h.castKeys, playlist: h.playlist } : h));
  }, [hero, heroDetails, snapshot]);

  // Cache instantané : mémorise l'accueil stabilisé (écriture ignorée s'il n'a pas changé).
  useEffect(() => {
    if (!freshRows) return;
    const timer = setTimeout(
      () => void saveHomeSnapshot(profileId, { hero: freshHero, heroSource, rows: freshRows }),
      SNAPSHOT_SAVE_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [profileId, freshHero, heroSource, freshRows]);

  // En attendant les données fraîches : le dernier accueil mémorisé (retraits du moment appliqués).
  const cachedRows = useMemo((): HomeRows | null => {
    if (freshRows || !snapshot) return null;
    const r = snapshot.rows;
    return {
      ...r,
      continueItems: r.continueItems.filter((c) => !hiddenKeys.has(c.key)),
      live: r.live.filter((s) => !hiddenKeys.has(s.key)),
    };
  }, [freshRows, snapshot, hiddenKeys]);

  const fromCache = !freshRows && !!cachedRows;
  const rows = freshRows ?? cachedRows;

  return {
    catalog,
    error,
    loading: catalog === null && !error,
    /** Accueil affiché depuis le cache instantané (rafraîchissement en cours). */
    fromCache,
    /** Ni données fraîches ni cache : squelette animé. */
    showSkeleton: !rows && !error && snapshot !== undefined,
    /** Lecture du cache en cours (< 100 ms) : rien à afficher encore. */
    hydrating: !rows && !error && snapshot === undefined,
    progress,
    trending,
    hero: fromCache && snapshot ? snapshot.hero : freshHero,
    heroSource: fromCache && snapshot ? snapshot.heroSource : heroSource,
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
