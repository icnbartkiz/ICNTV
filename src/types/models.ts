/** Modèles de données persistés de l'application. */

export interface ProfileAvatar {
  emoji: string;
  color: string;
}

export interface Profile {
  id: string;
  name: string;
  avatar: ProfileAvatar;
  /** Profil verrouillé par un code PIN (stocké dans SecureStore). */
  hasPin: boolean;
  /** Code PIN parental défini (stocké dans SecureStore). */
  hasParentalPin: boolean;
  createdAt: number;
}

export type PlaylistType = 'xtream' | 'm3u';

export interface XtreamAccountInfo {
  /** Statut renvoyé par le serveur : "Active", "Expired", "Banned", "Disabled"… */
  status: string;
  /** Date d'expiration en millisecondes, `null` = illimité. */
  expiresAt: number | null;
  maxConnections: number | null;
  activeConnections: number | null;
  isTrial: boolean;
  checkedAt: number;
}

/**
 * Profils autorisés à voir une playlist : `'all'` = tous les profils (y compris
 * ceux créés plus tard), sinon la liste explicite (le créateur toujours inclus).
 */
export type PlaylistSharing = 'all' | string[];

interface PlaylistBase {
  id: string;
  name: string;
  createdAt: number;
  /** Profil qui a ajouté la playlist (seul à pouvoir changer son partage). */
  ownerProfileId?: string;
  /** Absent sur les anciennes données : traité comme réservé au créateur. */
  sharedWith?: PlaylistSharing;
}

/** Les identifiants (username / password) sont stockés dans SecureStore, jamais ici. */
export interface XtreamPlaylist extends PlaylistBase {
  type: 'xtream';
  serverUrl: string;
  account?: XtreamAccountInfo;
  /** Format des flux live : MPEG-TS (défaut, le plus compatible) ou HLS. */
  liveFormat?: LiveStreamFormat;
  /** Utiliser xmltv.php (guide complet mis en cache) au lieu de l'EPG par chaîne. */
  useXmltv?: boolean;
}

export type LiveStreamFormat = 'ts' | 'm3u8';

/** L'URL M3U (contient souvent des identifiants) est stockée dans SecureStore. */
export interface M3UPlaylist extends PlaylistBase {
  type: 'm3u';
  entryCount?: number;
  /** URL d'un guide XMLTV (saisie ou détectée dans l'en-tête url-tvg). */
  epgUrl?: string;
}

export type Playlist = XtreamPlaylist | M3UPlaylist;

export type PlaylistSecret =
  | { type: 'xtream'; username: string; password: string }
  | { type: 'm3u'; url: string };

export type ContentKind = 'live' | 'vod' | 'series';

export interface Category {
  id: string;
  name: string;
  kind: ContentKind;
}

export interface CatalogItem {
  id: string;
  name: string;
  kind: ContentKind;
  categoryId: string;
  logo?: string;
  /** URL de lecture (absente pour une série : il faut passer par get_series_info). */
  streamUrl?: string;
  /** Identifiant EPG (tvg-id M3U / epg_channel_id Xtream). */
  epgId?: string;
  /** Extension du conteneur VOD (mp4, mkv…). */
  extension?: string;
}

export interface LibraryItem {
  playlistId: string;
  kind: ContentKind;
  itemId: string;
  name: string;
  logo?: string;
  /** Catégorie d'origine : sert à réappliquer le contrôle parental. */
  categoryId?: string;
  categoryName?: string;
  epgId?: string;
  extension?: string;
  /** Date d'ajout (favoris) ou de dernière lecture (historique). */
  at: number;
}

/** Programme TV (horaires en millisecondes UTC). */
export interface EpgProgramme {
  start: number;
  end: number;
  title: string;
  description?: string;
}
