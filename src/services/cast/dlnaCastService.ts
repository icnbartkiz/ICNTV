/**
 * Diffusion DLNA / UPnP vers les Smart TV du Wi-Fi (Samsung, LG, Sony, box TV…),
 * sans application tierce :
 * 1. découverte en TypeScript pur (aucun module natif UDP) : TV déjà connues, puis
 *    balayage HTTP du sous-réseau Wi-Fi sur les adresses de description UPnP connues,
 *    en ne gardant que les `MediaRenderer` ;
 * 2. description de l'appareil (XML `LOCATION`) : nom, services AVTransport et
 *    RenderingControl ;
 * 3. pilotage SOAP : `SetAVTransportURI` + `Play`, puis Pause / Seek / Stop /
 *    SetVolume / GetPositionInfo.
 * Le flux d'origine est envoyé tel quel (les TV lisent le MPEG-TS `.ts` et le MP4).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Network from 'expo-network';
import { Platform } from 'react-native';

import type { CastController, CastPlaybackState } from './castSession';

export interface DlnaDevice {
  /** UDN (`uuid:…`) ou adresse de description. */
  id: string;
  name: string;
  manufacturer: string;
  model: string;
  avTransport: DlnaService;
  renderingControl: DlnaService | null;
}

interface DlnaService {
  type: string;
  controlUrl: string;
}

export interface DlnaMedia {
  url: string;
  title: string;
  posterUrl?: string;
  startTime: number;
  isLive: boolean;
}

const SOAP_TIMEOUT_MS = 8000;
const POLL_MS = 2000;

/** Mobile uniquement (ni web, ni TV). */
export const isDlnaAvailable = () => Platform.OS !== 'web' && !Platform.isTV;

// --- XML minimal (descriptions UPnP et réponses SOAP) ---------------------------------------

const decodeXml = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** Contenu du premier élément `<name>` (préfixe d'espace de noms ignoré). */
function tag(xml: string, name: string): string | null {
  const m = new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'i').exec(xml);
  return m ? decodeXml(m[1].trim()) : null;
}

function resolveUrl(base: string, path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const origin = /^(https?:\/\/[^/]+)/i.exec(base)?.[1] ?? base;
  if (path.startsWith('/')) return origin + path;
  return base.replace(/[^/]*$/, '') + path;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function parseDescription(xml: string, location: string): DlnaDevice | null {
  const base = tag(xml, 'URLBase') || location;
  const services = [...xml.matchAll(/<(?:[\w-]+:)?service>([\s\S]*?)<\/(?:[\w-]+:)?service>/gi)].map((m) => ({
    type: tag(m[1], 'serviceType') ?? '',
    controlUrl: resolveUrl(base, tag(m[1], 'controlURL') ?? ''),
  }));
  const avTransport = services.find((s) => /:service:AVTransport:/i.test(s.type));
  if (!avTransport) return null;
  return {
    id: tag(xml, 'UDN') ?? location,
    name: tag(xml, 'friendlyName') ?? 'TV DLNA',
    manufacturer: tag(xml, 'manufacturer') ?? '',
    model: tag(xml, 'modelName') ?? '',
    avTransport,
    renderingControl: services.find((s) => /:service:RenderingControl:/i.test(s.type)) ?? null,
  };
}

// --- Découverte par balayage HTTP du sous-réseau --------------------------------------------

/**
 * Adresses de description UPnP connues des renderers vidéo (Samsung, Sony, Panasonic, LG,
 * box Android / Kodi, serveurs UPnP génériques). Aucun socket UDP : seulement `fetch`.
 */
const DESCRIPTION_PROBES: { port: number; paths: string[] }[] = [
  { port: 9197, paths: ['/dmr'] }, // Samsung (Tizen)
  { port: 7676, paths: ['/smp_14_', '/smp_15_', '/smp_16_'] }, // Samsung (anciens modèles)
  { port: 52323, paths: ['/dmr.xml', '/MediaRenderer/desc.xml'] }, // Sony Bravia
  { port: 55000, paths: ['/dmr.xml'] }, // Panasonic Viera
  { port: 1257, paths: ['/'] }, // LG (Netcast)
  { port: 49152, paths: ['/description.xml', '/rootDesc.xml', '/dmr.xml'] }, // libupnp / LG webOS / Philips
  { port: 49153, paths: ['/description.xml', '/rootDesc.xml'] },
  { port: 49154, paths: ['/description.xml'] },
  { port: 1400, paths: ['/xml/device_description.xml'] }, // renderers type Sonos/compatibles
  { port: 8200, paths: ['/rootDesc.xml'] },
];
const KNOWN_STORAGE_KEY = 'icntv.dlna.knownLocations';
const PROBE_TIMEOUT_MS = 1500;
const SCAN_CONCURRENCY = 24;

/** Description lue mais pas un renderer (ou erreur) : `null`. */
async function probe(location: string, isClosed: () => boolean): Promise<DlnaDevice | null> {
  if (isClosed()) return null;
  try {
    const response = await fetchWithTimeout(location, {}, PROBE_TIMEOUT_MS);
    if (!response.ok) return null;
    const xml = await response.text();
    if (!/MediaRenderer/i.test(xml)) return null;
    return parseDescription(xml, location);
  } catch {
    return null;
  }
}

/** Sonde un hôte : chaque port n'est essayé sur ses autres chemins que s'il répond. */
async function probeHost(ip: string, isClosed: () => boolean): Promise<{ device: DlnaDevice; location: string } | null> {
  const results = await Promise.all(
    DESCRIPTION_PROBES.map(async ({ port, paths }) => {
      for (const path of paths) {
        const location = `http://${ip}:${port}${path}`;
        const device = await probe(location, isClosed);
        if (device) return { device, location };
        if (isClosed()) return null;
      }
      return null;
    }),
  );
  return results.find((r) => r !== null) ?? null;
}

async function loadKnownLocations(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(KNOWN_STORAGE_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

async function rememberLocation(location: string): Promise<void> {
  const list = await loadKnownLocations();
  if (list.includes(location)) return;
  await AsyncStorage.setItem(KNOWN_STORAGE_KEY, JSON.stringify([location, ...list].slice(0, 12))).catch(() => undefined);
}

/** Les 254 adresses du /24 du téléphone (le sien exclu), voisins proches en premier. */
async function subnetHosts(): Promise<string[]> {
  const state = await Network.getNetworkStateAsync();
  if (state.type !== Network.NetworkStateType.WIFI && state.type !== Network.NetworkStateType.ETHERNET) return [];
  const ip = await Network.getIpAddressAsync();
  const m = /^(\d+\.\d+\.\d+)\.(\d+)$/.exec(ip);
  if (!m || ip === '0.0.0.0') return [];
  const own = Number(m[2]);
  const hosts: number[] = [];
  for (let h = 1; h <= 254; h++) if (h !== own) hosts.push(h);
  // Box et TV ont souvent des adresses basses : on commence par elles, puis par les voisines.
  hosts.sort((a, b) => Math.min(a, Math.abs(a - own)) - Math.min(b, Math.abs(b - own)));
  return hosts.map((h) => `${m[1]}.${h}`);
}

/**
 * Recherche les TV DLNA du Wi-Fi pendant `durationMs` au maximum : TV déjà connues
 * d'abord (instantané), puis balayage HTTP du sous-réseau. Chaque appareil est
 * signalé dès que sa description est lue. Renvoie la fonction d'arrêt.
 */
export function discoverDlnaDevices(
  onDevice: (device: DlnaDevice) => void,
  options: { durationMs?: number; onDone?: () => void } = {},
): () => void {
  const { durationMs = 20000, onDone } = options;
  let closed = false;
  const seenDevices = new Set<string>();
  const isClosed = () => closed;

  const stop = () => {
    if (closed) return;
    closed = true;
    clearTimeout(deadline);
    onDone?.();
  };
  const deadline = setTimeout(stop, durationMs);

  const found = (device: DlnaDevice, location: string) => {
    if (closed || seenDevices.has(device.id)) return;
    seenDevices.add(device.id);
    onDevice(device);
    void rememberLocation(location);
  };

  if (!isDlnaAvailable()) {
    stop();
    return stop;
  }

  void (async () => {
    try {
      const known = await loadKnownLocations();
      await Promise.all(
        known.map(async (location) => {
          const device = await probe(location, isClosed);
          if (device) found(device, location);
        }),
      );
      const queue = await subnetHosts();
      const worker = async () => {
        while (!closed && queue.length > 0) {
          const ip = queue.shift() as string;
          const hit = await probeHost(ip, isClosed);
          if (hit) found(hit.device, hit.location);
        }
      };
      await Promise.all(Array.from({ length: SCAN_CONCURRENCY }, worker));
    } catch {
      // réseau indisponible : fin de la recherche
    }
    stop();
  })();
  return stop;
}

// --- Pilotage SOAP ----------------------------------------------------------------------------

async function soap(service: DlnaService, action: string, args: Record<string, string | number>): Promise<string> {
  const body =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="${service.type}">` +
    Object.entries(args)
      .map(([k, v]) => `<${k}>${escapeXml(String(v))}</${k}>`)
      .join('') +
    `</u:${action}></s:Body></s:Envelope>`;
  const response = await fetchWithTimeout(
    service.controlUrl,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset="utf-8"',
        SOAPACTION: `"${service.type}#${action}"`,
      },
      body,
    },
    SOAP_TIMEOUT_MS,
  );
  const text = await response.text();
  if (!response.ok) {
    const code = tag(text, 'errorCode');
    const description = tag(text, 'errorDescription');
    throw new Error(`La TV a refusé « ${action} »${code ? ` (UPnP ${code}${description ? ` : ${description}` : ''})` : ''}.`);
  }
  return text;
}

function mimeOf(url: string): string {
  const path = url.split('?')[0].toLowerCase();
  if (path.endsWith('.m3u8')) return 'application/vnd.apple.mpegurl';
  if (path.endsWith('.mkv')) return 'video/x-matroska';
  if (path.endsWith('.avi')) return 'video/x-msvideo';
  if (path.endsWith('.ts')) return 'video/mp2t';
  if (/\/live\//.test(path) && !/\.\w{2,4}$/.test(path)) return 'video/mp2t';
  return 'video/mp4';
}

/** Métadonnées DIDL-Lite (exigées par de nombreuses TV Samsung / LG). */
function didl(media: DlnaMedia): string {
  const mime = mimeOf(media.url);
  const poster =
    media.posterUrl && /^https?:\/\//i.test(media.posterUrl)
      ? `<upnp:albumArtURI>${escapeXml(media.posterUrl)}</upnp:albumArtURI>`
      : '';
  return (
    '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
    'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">' +
    '<item id="0" parentID="-1" restricted="1">' +
    `<dc:title>${escapeXml(media.title)}</dc:title>` +
    '<upnp:class>object.item.videoItem</upnp:class>' +
    poster +
    `<res protocolInfo="http-get:*:${mime}:DLNA.ORG_OP=01;DLNA.ORG_FLAGS=01700000000000000000000000000000">${escapeXml(media.url)}</res>` +
    '</item></DIDL-Lite>'
  );
}

const pad = (n: number) => String(n).padStart(2, '0');
function toHms(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
function fromHms(value: string | null): number {
  const m = /^(\d+):(\d{2}):(\d{2})/.exec(value ?? '');
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Envoie le flux à la TV, lance la lecture et renvoie le contrôleur distant. */
export async function castToDlnaDevice(device: DlnaDevice, media: DlnaMedia): Promise<CastController> {
  const av = device.avTransport;
  const instance = { InstanceID: 0 };
  // Certaines TV refusent un nouveau média tant que le précédent joue.
  await soap(av, 'Stop', instance).catch(() => undefined);
  await soap(av, 'SetAVTransportURI', { ...instance, CurrentURI: media.url, CurrentURIMetaData: didl(media) });
  await soap(av, 'Play', { ...instance, Speed: 1 });

  if (!media.isLive && media.startTime > 5) {
    // Seek possible seulement une fois la lecture démarrée sur la TV.
    void (async () => {
      for (let attempt = 0; attempt < 5; attempt++) {
        await wait(1500);
        const ok = await soap(av, 'Seek', { ...instance, Unit: 'REL_TIME', Target: toHms(media.startTime) }).then(
          () => true,
          () => false,
        );
        if (ok) return;
      }
    })();
  }

  return {
    play: async () => {
      await soap(av, 'Play', { ...instance, Speed: 1 });
    },
    pause: async () => {
      await soap(av, 'Pause', instance);
    },
    seekTo: async (seconds) => {
      await soap(av, 'Seek', { ...instance, Unit: 'REL_TIME', Target: toHms(seconds) });
    },
    setVolume: async (volume) => {
      if (!device.renderingControl) throw new Error('Cette TV ne permet pas de régler le volume à distance.');
      await soap(device.renderingControl, 'SetVolume', {
        ...instance,
        Channel: 'Master',
        DesiredVolume: Math.round(volume * 100),
      });
    },
    stop: async () => {
      await soap(av, 'Stop', instance);
    },
    watch: (onState) => {
      let stopped = false;
      let sawPlaying = false;
      const poll = async () => {
        if (stopped) return;
        try {
          const [position, transport] = await Promise.all([
            soap(av, 'GetPositionInfo', instance),
            soap(av, 'GetTransportInfo', instance),
          ]);
          const state = tag(transport, 'CurrentTransportState') ?? '';
          const playing = state === 'PLAYING' || state === 'TRANSITIONING';
          if (playing) sawPlaying = true;
          const patch: Partial<CastPlaybackState> = {
            position: fromHms(tag(position, 'RelTime')),
            duration: fromHms(tag(position, 'TrackDuration')),
            playing,
            ended: sawPlaying && state === 'STOPPED',
          };
          if (!stopped) onState(patch);
        } catch {
          // TV momentanément injoignable : nouvel essai au prochain cycle.
        }
        if (!stopped) setTimeout(() => void poll(), POLL_MS);
      };
      void poll();
      return () => {
        stopped = true;
      };
    },
  };
}
