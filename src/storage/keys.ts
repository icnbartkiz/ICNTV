const NS = 'iptv';

/** Clés AsyncStorage (données non sensibles). */
export const storageKeys = {
  profiles: `${NS}:profiles`,
  lastProfileId: `${NS}:lastProfileId`,
  /** Toutes les playlists de l'appareil, avec leurs règles de partage. */
  allPlaylists: `${NS}:playlists`,
  /** Ancien stockage par profil (avant le partage) : migré puis ignoré. */
  legacyPlaylists: (profileId: string) => `${NS}:p:${profileId}:playlists`,
  favorites: (profileId: string) => `${NS}:p:${profileId}:favorites`,
  /** 🔖 « À regarder plus tard » (films et séries), du plus récent au plus ancien. */
  watchLater: (profileId: string) => `${NS}:p:${profileId}:watchLater`,
  history: (profileId: string) => `${NS}:p:${profileId}:history`,
  categoryLocks: (profileId: string, playlistId: string) =>
    `${NS}:p:${profileId}:locks:${playlistId}`,
  progress: (profileId: string) => `${NS}:p:${profileId}:progress`,
  /** Filtre « Tendances » de l'accueil (`all` ou id de playlist) : local, jamais synchronisé. */
  homeTrendingPlaylist: (profileId: string) => `${NS}:p:${profileId}:homeTrendingPlaylist`,
  /** Filtre « À la une » (hero) de l'accueil (`all` ou id de playlist) : local, jamais synchronisé. */
  homeHeroPlaylist: (profileId: string) => `${NS}:p:${profileId}:homeHeroPlaylist`,
  /** État d'abonnement Xtream en cache (statut, expiration, sessions ; aucun identifiant). */
  subscription: (playlistId: string) => `${NS}:subscription:${playlistId}`,
  /** Réglages de l'appareil (lecture, formats, VPN), communs à tous les profils. */
  deviceSettings: `${NS}:deviceSettings`,
  /** Synchronisation : Code Foyer, dernière synchro, empreintes de la dernière fusion. */
  syncState: `${NS}:sync:state`,
  /** Progressions en attente d'envoi (hors-ligne) : `${profileId}|${progressKey}`. */
  syncPendingProgress: `${NS}:sync:pendingProgress`,
  /** Progressions reçues pas encore retrouvées dans les playlists de l'appareil (réessayées). */
  syncUnresolvedProgress: `${NS}:sync:unresolvedProgress`,
  /** TV : identifiant de la dernière commande de cast traitée (jamais rejouée). */
  castLastHandled: `${NS}:cast:lastHandled`,
};

/** Clés SecureStore (alphanumérique, ".", "-", "_" uniquement). */
export const secureKeys = {
  profilePin: (profileId: string) => `profile_pin.${profileId}`,
  parentalPin: (profileId: string) => `parental_pin.${profileId}`,
  playlistSecret: (playlistId: string) => `playlist_secret.${playlistId}`,
  /** Clé API TMDB, partagée par tous les profils de l'appareil. */
  tmdbApiKey: 'tmdb_api_key',
  /** Clé Google AI Studio (Gemini) personnalisée, partagée par tous les profils. */
  aiApiKey: 'ai_api_key',
  /** Supabase : repli quand `EXPO_PUBLIC_SUPABASE_URL` / `_ANON_KEY` sont absents du build. */
  supabaseUrl: 'supabase_url',
  supabaseKey: 'supabase_key',
};
