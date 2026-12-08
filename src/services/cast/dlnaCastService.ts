/**
 * Diffusion DLNA / UPnP vers les Smart TV du Wi-Fi (Samsung, LG, Sony, box TV…),
 * sans application tierce :
 * 1. découverte SSDP : `M-SEARCH` multicast (239.255.255.250:1900) pour
 *    `urn:schemas-upnp-org:device:MediaRenderer:1` via `react-native-udp` ;
 * 2. description de l'appareil (XML `LOCATION`) : nom, services AVTransport et
 *    RenderingControl ;
 * 3. pilotage SOAP : `SetAVTransportURI` + `Play`, puis Pause / Seek / Stop /
 *    SetVolume / GetPositionInfo.
 * Le flux d'origine est envoyé tel quel (les TV lisent le MPEG-TS `.ts` et le MP4).
 */
import { NativeModules, Platform } from 'react-native';
import dgram from 'react-native-udp';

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

/** Sous-ensemble utilisé du socket `react-native-udp` (ses types n'exposent pas l'EventEmitter). */
interface UdpSocketLike {
  on(event: 'message', listener: (msg: { toString: (encoding?: string) => string }) => void): void;
  on(event: 'error', listener: (error: unknown) => void): void;
  bind(port: number, callback: () => void): void;
  send(msg: string, offset: undefined, length: undefined, port: number, address: string, callback: () => void): void;
  close(): void;
}

const SSDP_ADDRESS = '239.255.255.250';
const SSDP_PORT = 1900;
const SEARCH_TARGET = 'urn:schemas-upnp-org:device:MediaRenderer:1';
const DESCRIPTION_TIMEOUT_MS = 4000;
const SOAP_TIMEOUT_MS = 8000;
const POLL_MS = 2000;

/** Module UDP natif présent (build EAS) et pas sur une TV. */
export const isDlnaAvailable = () => Platform.OS !== 'web' && !Platform.isTV && !!NativeModules.UdpSockets;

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

async function describe(location: string): Promise<DlnaDevice | null> {
  const response = await fetchWithTimeout(location, {}, DESCRIPTION_TIMEOUT_MS);
  if (!response.ok) return null;
  const xml = await response.text();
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

// --- Découverte SSDP --------------------------------------------------------------------------

/**
 * Recherche les TV DLNA pendant `durationMs` ; chaque appareil est signalé dès
 * que sa description est lue. Renvoie la fonction d'arrêt.
 */
export function discoverDlnaDevices(
  onDevice: (device: DlnaDevice) => void,
  options: { durationMs?: number; onDone?: () => void } = {},
): () => void {
  const { durationMs = 6000, onDone } = options;
  if (!isDlnaAvailable()) {
    onDone?.();
    return () => undefined;
  }
  const seenLocations = new Set<string>();
  const seenDevices = new Set<string>();
  let closed = false;
  let socket: UdpSocketLike | null = null;
  const timers: ReturnType<typeof setTimeout>[] = [];

  const stop = () => {
    if (closed) return;
    closed = true;
    timers.forEach(clearTimeout);
    try {
      socket?.close();
    } catch {
      // déjà fermé
    }
    onDone?.();
  };

  const search = [
    'M-SEARCH * HTTP/1.1',
    `HOST: ${SSDP_ADDRESS}:${SSDP_PORT}`,
    'MAN: "ssdp:discover"',
    'MX: 2',
    `ST: ${SEARCH_TARGET}`,
    '',
    '',
  ].join('\r\n');

  try {
    socket = dgram.createSocket({ type: 'udp4', reusePort: true }) as unknown as UdpSocketLike;
    socket.on('error', () => stop());
    socket.on('message', (msg) => {
      const text = msg.toString('utf8');
      const location = /^location:\s*(.+)$/im.exec(text)?.[1]?.trim();
      if (!location || seenLocations.has(location)) return;
      seenLocations.add(location);
      void describe(location)
        .then((device) => {
          if (!device || closed || seenDevices.has(device.id)) return;
          seenDevices.add(device.id);
          onDevice(device);
        })
        .catch(() => undefined);
    });
    socket.bind(0, () => {
      if (closed || !socket) return;
      // Trois envois : l'UDP peut perdre des paquets.
      [0, 700, 1600].forEach((delay) =>
        timers.push(
          setTimeout(() => {
            if (closed || !socket) return;
            socket.send(search, undefined, undefined, SSDP_PORT, SSDP_ADDRESS, () => undefined);
          }, delay),
        ),
      );
    });
    timers.push(setTimeout(stop, durationMs));
  } catch {
    stop();
  }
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
