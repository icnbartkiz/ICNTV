/**
 * Lecture : format des flux live et ouverture dans un lecteur externe
 * (VLC, MX Player, Just Player…) via un intent Android VIEW.
 */
import { Linking, Platform } from 'react-native';

import { launchActivity } from './intents';
import type { LiveFormatPreference } from '@/storage/deviceSettings';

/** URL live Xtream : {serveur}/live/{user}/{pass}/{id}.{ts|m3u8} */
const XTREAM_LIVE_URL = /^(.*\/live\/[^/]+\/[^/]+\/[^/?#.]+)\.(ts|m3u8)([?#].*)?$/i;

/**
 * Applique le format choisi dans les Paramètres à une URL live Xtream.
 * `auto` conserve le format de la playlist ; les URL non Xtream sont inchangées.
 */
export function applyLiveFormat(url: string, format: LiveFormatPreference): string {
  if (format === 'auto') return url;
  const match = XTREAM_LIVE_URL.exec(url);
  if (!match) return url;
  return `${match[1]}.${format}${match[3] ?? ''}`;
}

export const LIVE_FORMAT_LABELS: Record<LiveFormatPreference, string> = {
  auto: 'Auto',
  ts: 'MPEG-TS (.ts)',
  m3u8: 'HLS (.m3u8)',
};

export const canUseExternalPlayer = Platform.OS === 'android';

export class ExternalPlayerError extends Error {}

/**
 * Ouvre le flux dans un lecteur externe. Android affiche le sélecteur
 * d'applications (ou ouvre directement le lecteur défini par défaut).
 */
export async function openInExternalPlayer(url: string, title?: string): Promise<void> {
  if (Platform.OS !== 'android') {
    if (await Linking.canOpenURL(url)) {
      await Linking.openURL(url);
      return;
    }
    throw new ExternalPlayerError('Lecteur externe disponible uniquement sur Android.');
  }
  const started = await launchActivity('android.intent.action.VIEW', {
    data: url,
    type: 'video/*',
    // « title » : VLC / MX Player affichent le nom de la chaîne au lieu de l'URL.
    extra: title ? { title } : undefined,
  });
  if (!started) {
    throw new ExternalPlayerError(
      'Aucun lecteur vidéo externe trouvé. Installez VLC ou MX Player puis réessayez.',
    );
  }
}
