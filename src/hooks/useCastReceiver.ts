import { useEffect } from 'react';
import { Alert, AppState, Platform } from 'react-native';

import {
  emitCastCommand,
  emitCastIncoming,
  isPlayPayload,
  takePendingCast,
  type CastPayload,
  type CastPlayPayload,
} from '@/services/cast/castService';
import { useSyncStatus } from '@/services/sync/syncEngine';
import { listAllPlaylists } from '@/storage/playlistRepository';
import { openPlayer } from '@/utils/navigation';

/** Intervalle de relève des commandes de cast (TV au premier plan uniquement). */
const POLL_MS = 3000;
/** Laisse le temps aux lecteurs ouverts de se fermer. */
const CLOSE_DELAY_MS = 400;

async function playCast(payload: CastPlayPayload) {
  const playlists = await listAllPlaylists();
  if (!playlists.some((p) => p.id === payload.params.playlistId)) {
    Alert.alert(
      'Lecture reçue',
      `« ${payload.title} » : la playlist n’est pas encore sur cette TV. Lancez « Synchroniser maintenant » puis réessayez.`,
    );
    return;
  }
  // Les lecteurs plein écran (fenêtres natives) se ferment d'abord, sinon ils couvriraient la nouvelle lecture.
  emitCastIncoming();
  await new Promise((resolve) => setTimeout(resolve, CLOSE_DELAY_MS));
  // Le lecteur revérifie le profil actif et le contrôle parental de CETTE TV.
  openPlayer({ ...payload.params, restart: undefined, position: String(payload.position_seconds) });
}

/** Lecture (nouveau flux) ou pilotage du lecteur ouvert (Lecture / Pause / Seek / Volume / Arrêt). */
async function handle(payload: CastPayload) {
  if (payload.command) emitCastCommand(payload.command);
  else if (isPlayPayload(payload)) await playCast(payload);
}

/**
 * Android TV : lance la lecture envoyée depuis un téléphone du même foyer
 * (bouton « 📡 Caster » › « Envoyer vers ma TV ICNTV »).
 */
export function useCastReceiver() {
  const { code } = useSyncStatus();
  useEffect(() => {
    if (!Platform.isTV || !code) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();
    const tick = async () => {
      if (AppState.currentState === 'active') {
        const payload = await takePendingCast(code, controller.signal).catch(() => null);
        if (payload && active) await handle(payload).catch(() => undefined);
      }
      if (active) timer = setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => {
      active = false;
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [code]);
}
