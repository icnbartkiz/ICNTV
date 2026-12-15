/**
 * Partage des fiches Film & Série.
 *
 * - `buildShareContent` : message propre (titre, type, année, note TMDB,
 *   synopsis tronqué à 220 caractères, lien TMDB, « Partagé depuis ICNTV »).
 * - Mobile : `shareMediaNative` ouvre la feuille de partage du système
 *   (`Share.share({ title, message, url })`).
 * - Android TV : l'URL alimente le QR code de `ShareMediaModal`, et
 *   `recommendToHousehold` dépose la fiche dans `households.shared_recommendations`
 *   pour les autres appareils du foyer (Code Foyer connecté).
 */
import { Platform, Share } from 'react-native';

import { getSyncStatus } from '../sync/syncEngine';
import { addSharedRecommendation } from '../sync/supabaseSyncService';

/** Ce qu'il faut d'une fiche pour la partager (sous-ensemble de `MediaDetails`). */
export interface ShareableMedia {
  kind: 'vod' | 'series';
  title: string;
  year?: number;
  /** Note TMDB sur 10. */
  rating?: number;
  overview?: string;
  tmdbId?: number;
  poster?: string;
}

/** Où retrouver la fiche dans ICNTV (pour l'ouvrir depuis un autre appareil du foyer). */
export interface ShareOrigin {
  playlistId: string;
  itemId: string;
  categoryId?: string;
}

export const SHARE_SYNOPSIS_MAX = 220;
const SIGNATURE = 'Partagé depuis ICNTV';

const typeLabel = (kind: ShareableMedia['kind']) => (kind === 'series' ? 'Série' : 'Film');

/**
 * Synopsis tronqué proprement : au dernier espace avant la limite (jamais au
 * milieu d'un mot), ponctuation finale retirée, puis « … ».
 */
export function truncateSynopsis(text: string | undefined, max = SHARE_SYNOPSIS_MAX): string {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  const base = lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${base.replace(/[\s,;:.\-–—]+$/, '')}…`;
}

/** Fiche TMDB (`/movie/{id}` ou `/tv/{id}`), sinon recherche TMDB par titre. */
export function mediaShareUrl(media: ShareableMedia): string {
  const path = media.kind === 'series' ? 'tv' : 'movie';
  if (media.tmdbId) return `https://www.themoviedb.org/${path}/${media.tmdbId}`;
  return `https://www.themoviedb.org/search/${path}?query=${encodeURIComponent(media.title.trim())}`;
}

export interface ShareContent {
  title: string;
  message: string;
  url: string;
}

/**
 * 🎬 Inception (2010)
 * Film · ★ 8.4/10 TMDB
 *
 * Synopsis…
 *
 * 🔗 https://www.themoviedb.org/movie/27205
 * — Partagé depuis ICNTV
 */
export function buildShareContent(media: ShareableMedia, { includeUrl = true }: { includeUrl?: boolean } = {}): ShareContent {
  const url = mediaShareUrl(media);
  const icon = media.kind === 'series' ? '🎞️' : '🎬';
  const heading = `${icon} ${media.title}${media.year ? ` (${media.year})` : ''}`;
  const meta = [typeLabel(media.kind), media.year ? String(media.year) : null, media.rating ? `★ ${media.rating.toFixed(1)}/10 TMDB` : null]
    .filter(Boolean)
    .join(' · ');
  const synopsis = truncateSynopsis(media.overview);
  const message = [heading, meta, synopsis ? `\n${synopsis}` : null, includeUrl ? `\n🔗 ${url}` : null, `— ${SIGNATURE}`]
    .filter((line): line is string => line !== null)
    .join('\n');
  return { title: `${media.title} · ${typeLabel(media.kind)}`, message, url };
}

/**
 * Feuille de partage du système (mobile). iOS partage `url` à part : le lien
 * n'est alors pas répété dans le message ; Android n'utilise que `message`.
 * Renvoie `false` si l'utilisateur a fermé la feuille sans partager.
 */
export async function shareMediaNative(media: ShareableMedia): Promise<boolean> {
  const content = buildShareContent(media, { includeUrl: Platform.OS !== 'ios' });
  const result = await Share.share(
    { title: content.title, message: content.message, url: content.url },
    { dialogTitle: `Partager « ${media.title} »`, subject: content.title },
  );
  return result.action !== Share.dismissedAction;
}

// --- Recommandation au foyer ------------------------------------------------------------

/** Élément de `households.shared_recommendations`. */
export interface SharedRecommendation {
  /** Identifiant stable de l'œuvre : une même fiche recommandée deux fois n'apparaît qu'une fois. */
  id: string;
  kind: 'vod' | 'series';
  title: string;
  year?: number;
  rating?: number;
  tmdb_id?: number;
  poster?: string;
  overview?: string;
  share_url: string;
  shared_at: string;
  /** Profil qui recommande (nom affiché). */
  from_profile?: string;
  origin?: ShareOrigin;
}

/** Code Foyer de cet appareil, `null` s'il n'est relié à aucun foyer. */
export const householdCode = () => getSyncStatus().code;

const recommendationId = (media: ShareableMedia) =>
  media.tmdbId
    ? `tmdb:${media.kind === 'series' ? 'tv' : 'movie'}:${media.tmdbId}`
    : `title:${media.kind}:${media.title.trim().toLowerCase()}${media.year ? `:${media.year}` : ''}`;

/** Dépose la fiche dans les recommandations du foyer (Supabase). Lève une erreur lisible sinon. */
export async function recommendToHousehold(media: ShareableMedia, extra: { origin?: ShareOrigin; fromProfile?: string } = {}): Promise<void> {
  const code = householdCode();
  if (!code) throw new Error('Aucun Code Foyer connecté : Paramètres › Synchronisation & Multi-appareils.');
  const recommendation: SharedRecommendation = {
    id: recommendationId(media),
    kind: media.kind,
    title: media.title,
    year: media.year,
    rating: media.rating,
    tmdb_id: media.tmdbId,
    poster: media.poster,
    overview: truncateSynopsis(media.overview),
    share_url: mediaShareUrl(media),
    shared_at: new Date().toISOString(),
    from_profile: extra.fromProfile,
    origin: extra.origin,
  };
  await addSharedRecommendation(code, recommendation);
}
