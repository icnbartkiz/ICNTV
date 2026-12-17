import type { ContinueItem, DiscoveryItem, LiveShortcut } from '@/services/discovery';
import type { MediaDetails, SeriesDetails } from '@/services/metadata/mediaDetails';
import { progressKey, resumePosition, type ProgressMap } from '@/storage/progressRepository';
import { openMediaDetail, openPlayer } from '@/utils/navigation';

const tmdbParam = (id: number | undefined) => (id ? String(id) : undefined);

/** Fiche film / série (Infos, casting, épisodes). */
export function openDetail(d: DiscoveryItem) {
  openMediaDetail(d.playlist, d.item, d.categoryName);
}

const isSeriesDetails = (details: MediaDetails | SeriesDetails | null): details is SeriesDetails =>
  !!details && 'seasons' in details;

/**
 * Lecture immédiate : un film démarre (reprise automatique) ; pour une série, le
 * dernier épisode commencé, sinon le suivant, sinon S1E1. Sans liste d'épisodes,
 * la fiche de la série s'ouvre.
 */
export function playNow(d: DiscoveryItem, details: MediaDetails | SeriesDetails | null, progress: ProgressMap) {
  if (d.kind === 'vod' || d.playlist.type === 'm3u') {
    openPlayer({
      playlistId: d.playlist.id,
      kind: 'vod',
      itemId: d.item.id,
      categoryId: d.item.categoryId,
      categoryName: d.categoryName,
      title: d.title,
      extension: details?.extension ?? d.item.extension,
      tmdbId: tmdbParam(details?.tmdbId ?? d.tmdbId),
      logo: d.poster,
    });
    return;
  }
  if (!isSeriesDetails(details) || details.seasons.length === 0) {
    openDetail(d);
    return;
  }
  const episodes = details.seasons.flatMap((s) => s.episodes);
  let index = 0;
  let lastAt = 0;
  episodes.forEach((e, i) => {
    const p = progress[progressKey(d.playlist.id, 'episode', e.id)];
    if (p && p.updatedAt > lastAt) {
      lastAt = p.updatedAt;
      index = resumePosition(p) > 0 ? i : Math.min(i + 1, episodes.length - 1);
    }
  });
  const e = episodes[index];
  openPlayer({
    playlistId: d.playlist.id,
    kind: 'episode',
    itemId: e.id,
    categoryId: d.item.categoryId,
    categoryName: d.categoryName,
    title: `${details.title} · S${e.season} E${e.number} · ${e.title}`,
    extension: e.extension,
    seriesId: d.item.id,
    seriesTitle: details.title,
    season: String(e.season),
    episode: String(e.number),
    tmdbId: tmdbParam(details.tmdbId ?? d.tmdbId),
    logo: details.poster ?? d.poster,
  });
}

/** Reprise d'un film ou d'un épisode à la position sauvegardée. */
export function resume(c: ContinueItem) {
  openPlayer({
    playlistId: c.playlist.id,
    kind: c.kind,
    itemId: c.id,
    categoryId: c.meta.categoryId,
    categoryName: c.meta.categoryName ?? '',
    title: c.meta.title,
    extension: c.meta.extension,
    seriesId: c.meta.seriesId,
    seriesTitle: c.meta.seriesTitle,
    season: c.meta.season === undefined ? undefined : String(c.meta.season),
    episode: c.meta.episode === undefined ? undefined : String(c.meta.episode),
    tmdbId: tmdbParam(c.meta.tmdbId),
    logo: c.meta.logo,
  });
}

/** Chaîne en plein écran, zapping dans sa catégorie d'origine. */
export function zapTo(s: LiveShortcut) {
  openPlayer({
    playlistId: s.playlist.id,
    kind: 'live',
    itemId: s.item.itemId,
    categoryId: s.item.categoryId ?? '',
    categoryName: s.item.categoryName ?? '',
    title: s.item.name,
    logo: s.item.logo,
  });
}

/** Fiche du film, ou de la série de l'épisode, d'une carte « Reprendre la lecture ». */
export function openContinueDetail(c: ContinueItem) {
  openMediaDetail(
    c.playlist,
    c.kind === 'vod'
      ? { id: c.id, name: c.title, kind: 'vod', categoryId: c.meta.categoryId, logo: c.logo, extension: c.meta.extension }
      : { id: c.meta.seriesId ?? c.id, name: c.title, kind: 'series', categoryId: c.meta.categoryId, logo: c.logo },
    c.meta.categoryName,
  );
}
