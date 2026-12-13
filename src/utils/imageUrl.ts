/**
 * Tailles d'image TMDB adaptées à l'affichage : une affiche de grille ne
 * dépasse jamais ~250 px de large, une bannière ~1 000 px. Les fournisseurs
 * IPTV (Xtream, M3U) renvoient souvent des URL TMDB en `original` (plusieurs
 * Mo par affiche) : on les réécrit pour réduire réseau, décodage et RAM.
 */
export type ImageUsage = 'poster' | 'backdrop';

const TMDB_SIZE: Record<ImageUsage, string> = {
  poster: 'w342',
  backdrop: 'w780',
};

/** `https://image.tmdb.org/t/p/<taille>/<fichier>` (taille : original, w500, w600_and_h900_bestv2…). */
const TMDB_IMAGE = /^(https?:\/\/image\.tmdb\.org\/t\/p\/)[^/]+(\/[^/?#]+)/i;

/** URL d'image à la taille optimale ; les autres hôtes sont renvoyés tels quels. */
export function optimizeImageUrl(url: string | undefined, usage: ImageUsage): string | undefined {
  if (!url) return url;
  const match = TMDB_IMAGE.exec(url);
  return match ? `${match[1]}${TMDB_SIZE[usage]}${match[2]}` : url;
}
