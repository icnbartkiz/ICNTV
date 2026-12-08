import { router } from 'expo-router';

import type { CatalogItem, Playlist } from '@/types/models';

/**
 * Retour à l'écran précédent exact. L'accueil n'est utilisé qu'en dernier
 * recours, si l'historique de navigation est réellement vide.
 */
export function goBack() {
  if (router.canGoBack()) router.back();
  else router.navigate('/home');
}

/**
 * Ouvre la fiche d'un film ou d'une série.
 * Les séries Xtream ont une fiche avec saisons / épisodes ; les « séries » d'une
 * playlist M3U sont des vidéos uniques et utilisent la fiche film.
 */
export function openMediaDetail(playlist: Playlist, item: CatalogItem, categoryName?: string) {
  const params = {
    playlistId: playlist.id,
    itemId: item.id,
    kind: item.kind,
    categoryId: item.categoryId,
    categoryName: categoryName ?? '',
    name: item.name,
    logo: item.logo ?? '',
    extension: item.extension ?? '',
  };
  if (item.kind === 'series' && playlist.type === 'xtream') {
    router.push({ pathname: '/playlist/[playlistId]/series/[itemId]', params });
  } else {
    router.push({ pathname: '/playlist/[playlistId]/movie/[itemId]', params });
  }
}

export interface PlayerParams {
  playlistId: string;
  kind: 'live' | 'vod' | 'episode';
  itemId: string;
  categoryId: string;
  categoryName: string;
  title: string;
  extension?: string;
  /** Épisode : série parente (historique, retour). */
  seriesId?: string;
  seriesTitle?: string;
  /** Épisode : numéros de saison et d'épisode (synchronisation multi-appareils). */
  season?: string;
  episode?: string;
  /** Identifiant TMDB du film ou de la série, s'il est connu. */
  tmdbId?: string;
  logo?: string;
  /** "1" : ignorer la position sauvegardée. */
  restart?: string;
  /** Position de départ imposée en secondes (cast depuis un autre appareil). */
  position?: string;
  /** Durée connue du catalogue / TMDB (minutes) : secours si le flux ne la remonte pas. */
  durationMin?: string;
}

export function openPlayer(params: PlayerParams) {
  router.push({
    pathname: '/player',
    params: Object.fromEntries(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== ''),
    ) as Record<string, string>,
  });
}
