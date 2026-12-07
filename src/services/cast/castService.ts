/**
 * Cast depuis le mobile :
 * - « Envoyer vers ma TV ICNTV » : commande de lecture écrite dans
 *   `households.cast_payload` (Foyer Supabase) ; la TV du foyer la relit toutes
 *   les quelques secondes et lance la lecture à la même position ;
 * - « Cast universel » : ouverture du flux dans une application de cast
 *   (BubbleUPnP, Web Video Caster, VLC…), partage système ou copie de l'URL.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Clipboard from 'expo-clipboard';
import { Share } from 'react-native';

import { openInExternalPlayer } from '../playback';
import { fetchCastPayload, sendCastPayload } from '../sync/supabaseSyncService';
import { getSyncStatus } from '../sync/syncEngine';
import { storageKeys } from '@/storage/keys';
import type { PlayerParams } from '@/utils/navigation';

/** Ce que l'écran courant propose de caster. */
export interface CastTarget {
  /** URL du flux (contient les identifiants IPTV : ne jamais la journaliser). */
  url: string;
  title: string;
  /** Paramètres du lecteur : la TV relit le flux dans SES playlists (contrôle parental compris). */
  params: PlayerParams;
  positionSeconds: number;
}

export interface CastPayload {
  v: 1;
  id: string;
  url: string;
  title: string;
  kind: PlayerParams['kind'];
  position_seconds: number;
  sent_at: string;
  params: PlayerParams;
}

/** Une commande plus ancienne est ignorée (TV allumée bien après l'envoi). */
const CAST_FRESH_MS = 3 * 60_000;

export const hasHouseholdTv = () => !!getSyncStatus().code;

export async function sendToHouseholdTv(target: CastTarget): Promise<void> {
  const code = getSyncStatus().code;
  if (!code) {
    throw new Error('Cet appareil n’est relié à aucun foyer : Paramètres › Synchronisation & Multi-appareils.');
  }
  const payload: CastPayload = {
    v: 1,
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    url: target.url,
    title: target.title,
    kind: target.params.kind,
    position_seconds: Math.max(0, Math.floor(target.positionSeconds)),
    sent_at: new Date().toISOString(),
    params: target.params,
  };
  await sendCastPayload(code, payload);
}

/** Android : sélecteur d'applications vidéo / cast (BubbleUPnP, Web Video Caster, VLC…). */
export const openInCastApp = (target: CastTarget) => openInExternalPlayer(target.url, target.title);

/** Partage système (Google Home, applications de cast, messagerie…). */
export async function shareStreamUrl(target: CastTarget): Promise<void> {
  await Share.share({ message: target.url, title: target.title });
}

export async function copyStreamUrl(target: CastTarget): Promise<void> {
  await Clipboard.setStringAsync(target.url);
}

// --- Réception (TV) -------------------------------------------------------------------------

const incomingListeners = new Set<() => void>();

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

function parsePayload(raw: unknown): CastPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Partial<CastPayload>;
  const params = p.params;
  if (typeof p.id !== 'string' || typeof p.sent_at !== 'string' || !params || typeof params !== 'object') return null;
  if (typeof params.playlistId !== 'string' || typeof params.itemId !== 'string' || typeof params.kind !== 'string') return null;
  if (!['live', 'vod', 'episode'].includes(params.kind)) return null;
  return p as CastPayload;
}

/**
 * Commande de cast en attente pour cette TV : récente et pas encore traitée
 * (marquée traitée avant d'être renvoyée, pour ne jamais la rejouer).
 */
export async function takePendingCast(code: string, signal?: AbortSignal): Promise<CastPayload | null> {
  const payload = parsePayload(await fetchCastPayload(code, signal));
  if (!payload) return null;
  const sentAt = Date.parse(payload.sent_at);
  if (!Number.isFinite(sentAt) || Math.abs(Date.now() - sentAt) > CAST_FRESH_MS) return null;
  const handled = await AsyncStorage.getItem(storageKeys.castLastHandled).catch(() => null);
  if (handled === payload.id) return null;
  await AsyncStorage.setItem(storageKeys.castLastHandled, payload.id).catch(() => undefined);
  return payload;
}
