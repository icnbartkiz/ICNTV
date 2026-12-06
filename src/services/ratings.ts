/**
 * Notes connues pendant la session, par élément (`${playlistId}:${kind}:${id}`).
 * Une note TMDB (fiche enrichie, tendances) prime sur la note de la playlist ;
 * les grilles lisent ce registre de façon synchrone pour leurs badges et tris.
 */
const tmdbRatings = new Map<string, number>();

export function rememberTmdbRating(key: string, rating: number | undefined) {
  if (rating && rating > 0) tmdbRatings.set(key, Math.round(rating * 10) / 10);
}

/** Note TMDB si l'élément a été enrichi, sinon la note fournie par la playlist. */
export function resolveRating(key: string, playlistRating?: number): number | undefined {
  return tmdbRatings.get(key) ?? (playlistRating && playlistRating > 0 ? playlistRating : undefined);
}

/** « ★ 8.2 » (rien si aucune note). */
export const formatRating = (rating: number | undefined) =>
  rating && rating > 0 ? `★ ${rating.toFixed(1)}` : undefined;
