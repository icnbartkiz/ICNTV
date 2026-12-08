/**
 * Diffusion vers « Ma TV ICNTV » (TV du même Foyer Supabase) :
 * - le téléphone écrit une commande dans `households.cast_payload` (lecture
 *   d'un flux à une position donnée, puis Lecture / Pause / Seek / Volume / Arrêt) ;
 * - la TV relit ce champ toutes les 3 s, exécute la commande puis le remet à
 *   `null` (aucune relance en boucle).
 * Fonctionne avec tous les formats (y compris `.ts`) : la TV relit le flux dans
 * SES playlists, contrôle parental compris.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Clipboard from 'expo-clipboard';

import type { CastController } from './castSession';
import { clearCastPayload, fetchCastPayload, sendCastPayload } from '../sync/supabaseSyncService';
import { getSyncStatus } from '../sync/syncEngine';
import { storageKeys } from '@/storage/keys';
import type { PlayerParams } from '@/utils/navigation';

/** Ce que l'écran courant propose de diffuser. */
export interface CastTarget {
  /** URL du flux (contient les identifiants IPTV : ne jamais la journaliser). */
  url: string;
  title: string;
  /** Paramètres du lecteur : la TV relit le flux dans SES playlists (contrôle parental compris). */
  params: PlayerParams;
  positionSeconds: number;
  /** Affiche (Chromecast / DLNA). */
  posterUrl?: string;
  /** Durée connue (secondes) : barre de progression du mini-contrôleur. */
  durationSeconds?: number;
}

export type CastCommand =
  | { action: 'play' | 'pause' | 'stop' }
  | { action: 'seek'; value: number }
  | { action: 'volume'; value: number };

export interface CastPayload {
  v: 1;
  id: string;
  sent_at: string;
  /** Commande de pilotage ; absente = lancement d'une lecture. */
  command?: CastCommand;
  url?: string;
  title?: string;
  kind?: PlayerParams['kind'];
  position_seconds?: number;
  params?: PlayerParams;
}

export interface CastPlayPayload extends CastPayload {
  url: string;
  title: string;
  kind: PlayerParams['kind'];
  position_seconds: number;
  params: PlayerParams;
}

/** Une lecture plus ancienne est ignorée (TV allumée bien après l'envoi). */
const PLAY_FRESH_MS = 3 * 60_000;
/** Une commande de pilotage n'a de sens que tout de suite. */
const COMMAND_FRESH_MS = 30_000;

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const hasHouseholdTv = () => !!getSyncStatus().code;

function requireCode(): string {
  const code = getSyncStatus().code;
  if (!code) {
    throw new Error('Cet appareil n’est relié à aucun foyer : Paramètres › Synchronisation & Multi-appareils.');
  }
  return code;
}

export async function sendToHouseholdTv(target: CastTarget): Promise<void> {
  const payload: CastPlayPayload = {
    v: 1,
    id: newId(),
    sent_at: new Date().toISOString(),
    url: target.url,
    title: target.title,
    kind: target.params.kind,
    position_seconds: Math.max(0, Math.floor(target.positionSeconds)),
    params: target.params,
  };
  await sendCastPayload(requireCode(), payload);
}

async function sendHouseholdCommand(command: CastCommand): Promise<void> {
  const payload: CastPayload = { v: 1, id: newId(), sent_at: new Date().toISOString(), command };
  await sendCastPayload(requireCode(), payload);
}

/**
 * Pilotage de la TV ICNTV. La TV ne renvoie pas son statut : la position
 * affichée est estimée côté téléphone (position de départ + temps écoulé).
 */
export function householdTvController(startPosition: number): CastController {
  let playing = true;
  let base = startPosition;
  let since = Date.now();
  const position = () => base + (playing ? (Date.now() - since) / 1000 : 0);
  const rebase = (next: number, nextPlaying = playing) => {
    base = next;
    since = Date.now();
    playing = nextPlaying;
  };
  return {
    play: async () => {
      await sendHouseholdCommand({ action: 'play' });
      rebase(position(), true);
    },
    pause: async () => {
      await sendHouseholdCommand({ action: 'pause' });
      rebase(position(), false);
    },
    seekTo: async (seconds) => {
      await sendHouseholdCommand({ action: 'seek', value: Math.max(0, Math.floor(seconds)) });
      rebase(seconds);
    },
    setVolume: (volume) => sendHouseholdCommand({ action: 'volume', value: volume }),
    stop: () => sendHouseholdCommand({ action: 'stop' }),
    watch: (onState) => {
      const timer = setInterval(() => onState({ position: position() }), 1000);
      return () => clearInterval(timer);
    },
  };
}

export async function copyStreamUrl(target: CastTarget): Promise<void> {
  await Clipboard.setStringAsync(target.url);
}

// --- Réception (TV) -------------------------------------------------------------------------

const incomingListeners = new Set<() => void>();
const commandListeners = new Set<(command: CastCommand) => void>();

/** Lecture castée sur le point de démarrer : les lecteurs ouverts se mettent en pause et quittent le plein écran. */
export function onCastIncoming(listener: () => void): () => void {
  incomingListeners.add(listener);
  return () => {
    incomingListeners.delete(listener);
  };
}

export function emitCastIncoming() {
  incomingListeners.forEach((l) => l());
}

/** Commande de pilotage reçue du téléphone (lecteur ouvert sur la TV). */
export function onCastCommand(listener: (command: CastCommand) => void): () => void {
  commandListeners.add(listener);
  return () => {
    commandListeners.delete(listener);
  };
}

export function emitCastCommand(command: CastCommand) {
  commandListeners.forEach((l) => l(command));
}

const COMMAND_ACTIONS = new Set(['play', 'pause', 'stop', 'seek', 'volume']);

function parsePayload(raw: unknown): CastPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Partial<CastPayload>;
  if (typeof p.id !== 'string' || typeof p.sent_at !== 'string') return null;
  if (p.command) {
    const c = p.command as { action?: unknown; value?: unknown };
    if (typeof c.action !== 'string' || !COMMAND_ACTIONS.has(c.action)) return null;
    if ((c.action === 'seek' || c.action === 'volume') && typeof c.value !== 'number') return null;
    return p as CastPayload;
  }
  const params = p.params;
  if (!params || typeof params !== 'object') return null;
  if (typeof params.playlistId !== 'string' || typeof params.itemId !== 'string' || typeof params.kind !== 'string') return null;
  if (!['live', 'vod', 'episode'].includes(params.kind)) return null;
  return p as CastPayload;
}

export const isPlayPayload = (p: CastPayload): p is CastPlayPayload => !p.command && !!p.params;

/**
 * Commande en attente pour cette TV : récente et pas encore traitée. Elle est
 * marquée traitée localement puis effacée du foyer (`cast_payload = null`),
 * pour ne jamais être rejouée.
 */
export async function takePendingCast(code: string, signal?: AbortSignal): Promise<CastPayload | null> {
  const payload = parsePayload(await fetchCastPayload(code, signal));
  if (!payload) return null;
  const handled = await AsyncStorage.getItem(storageKeys.castLastHandled).catch(() => null);
  if (handled === payload.id) return null;
  await AsyncStorage.setItem(storageKeys.castLastHandled, payload.id).catch(() => undefined);
  void clearCastPayload(code, payload.id).catch(() => undefined);
  const sentAt = Date.parse(payload.sent_at);
  const maxAge = payload.command ? COMMAND_FRESH_MS : PLAY_FRESH_MS;
  if (!Number.isFinite(sentAt) || Math.abs(Date.now() - sentAt) > maxAge) return null;
  return payload;
}
