/**
 * Clé média indépendante de l'appareil et de la playlist, pour qu'un film ou un
 * épisode commencé sur mobile reprenne au même minutage sur la TV :
 * - `tmdb:movie:<id>` / `tmdb:tv:<id>:s01e02` quand l'identifiant TMDB est connu ;
 * - sinon `title:<titre_normalise>:movie` / `title:<titre_normalise>:series:s01e02`.
 */
import { parseProgressKey, type ProgressMeta } from '@/storage/progressRepository';
import { normalizeForMatch } from '@/utils/mediaTitle';

const pad = (n: number) => String(n).padStart(2, '0');

/** « Série · S1 E2 · Titre » → { season: 1, episode: 2 } (titres construits par l'app). */
function episodeFromTitle(title: string): { season: number; episode: number } | null {
  const m = /\bS(\d{1,3})\s*E(\d{1,4})\b/i.exec(title);
  return m ? { season: Number(m[1]), episode: Number(m[2]) } : null;
}

const slug = (value: string) =>
  normalizeForMatch(value)
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

/**
 * Clé normalisée d'une progression. `null` si le titre est inconnu : l'entrée
 * reste alors identifiée par sa clé locale.
 */
export function mediaKeyFor(localKey: string, meta: ProgressMeta | undefined): string | null {
  const parsed = parseProgressKey(localKey);
  if (!parsed || !meta) return null;
  if (parsed.kind === 'vod') {
    if (meta.tmdbId) return `tmdb:movie:${meta.tmdbId}`;
    const title = slug(meta.title);
    return title ? `title:${title}:movie` : null;
  }
  const ep =
    meta.season !== undefined && meta.episode !== undefined
      ? { season: meta.season, episode: meta.episode }
      : episodeFromTitle(meta.title);
  if (!ep) return null;
  const suffix = `s${pad(ep.season)}e${pad(ep.episode)}`;
  if (meta.tmdbId) return `tmdb:tv:${meta.tmdbId}:${suffix}`;
  const series = slug(meta.seriesTitle ?? meta.title.split('·')[0] ?? '');
  return series ? `title:${series}:series:${suffix}` : null;
}

/** Clé de repli : la clé locale (stable entre appareils, les playlists gardent leur identifiant). */
export const syncKeyFor = (localKey: string, meta: ProgressMeta | undefined) => mediaKeyFor(localKey, meta) ?? `local:${localKey}`;
