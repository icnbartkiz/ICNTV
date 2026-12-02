import { useCallback, useEffect } from 'react';
import { useVideoPlayer, type VideoPlayer, type VideoSource } from 'expo-video';

/**
 * Construit la source vidéo. HLS est déclaré explicitement pour les .m3u8 ;
 * pour le reste (MPEG-TS, MP4, MKV…) ExoPlayer détecte le conteneur.
 */
export function buildVideoSource(uri: string, title?: string): VideoSource {
  const isHls = /\.m3u8(\?|$)/i.test(uri);
  return {
    uri,
    contentType: isHls ? 'hls' : 'auto',
    metadata: title ? { title } : undefined,
  };
}

/** Positionne la lecture (le lecteur natif se pilote par affectation). */
const seekTo = (player: VideoPlayer, seconds: number) => {
  player.currentTime = seconds;
};

/**
 * Lecteur unique réutilisé pour toutes les chaînes : changer d'URL remplace la
 * source sans recréer le lecteur natif (zapping rapide, aperçu -> plein écran
 * sans coupure). `startAt` (secondes) reprend la lecture à une position donnée.
 */
export function useStreamPlayer(uri: string | null | undefined, title?: string, startAt = 0) {
  const player = useVideoPlayer(null, (p) => {
    p.timeUpdateEventInterval = 1;
  });

  const load = useCallback(() => {
    if (!uri) {
      player.pause();
      void player.replaceAsync(null);
      return;
    }
    void player
      .replaceAsync(buildVideoSource(uri, title))
      .then(() => {
        if (startAt > 0) seekTo(player, startAt);
        player.play();
      })
      .catch((error: unknown) => console.warn('[player] chargement impossible', error));
    // Le titre et la position de départ ne justifient pas de recharger le flux.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player, uri]);

  useEffect(load, [load]);

  return { player, reload: load };
}
