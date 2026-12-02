/**
 * Parseur XMLTV incrémental, sans dépendance.
 *
 * Les guides XMLTV pèsent souvent 50 à 300 Mo : on ne construit jamais d'arbre XML.
 * Le flux est lu par morceaux, seuls les éléments <channel> et <programme> sont
 * extraits par recherche de balises, et on ne conserve que :
 *   - les programmes dans une fenêtre temporelle (par défaut -3 h / +36 h),
 *   - les chaînes utiles quand on connaît la liste (tvg-id / noms de la playlist).
 */
import { fetch } from 'expo/fetch';

import { createTimeoutSignal, NetworkError, toNetworkError } from '../http';
import type { EpgProgramme } from '@/types/models';

export interface XmltvGuide {
  /** Programmes triés par heure de début, par identifiant de chaîne XMLTV. */
  programmes: Map<string, EpgProgramme[]>;
  /** Nom de chaîne normalisé -> identifiant XMLTV (correspondance de secours). */
  channelIdsByName: Map<string, string>;
}

export interface XmltvParseOptions {
  signal?: AbortSignal;
  onProgress?: (programmeCount: number) => void;
  /** Fenêtre conservée, en ms relatifs à maintenant. */
  windowStartMs?: number;
  windowEndMs?: number;
  /** Limite le guide aux chaînes de la playlist (identifiants et/ou noms). */
  wantedChannelIds?: Set<string>;
  wantedChannelNames?: Set<string>;
  /** Tronque les descriptions (mémoire). */
  maxDescriptionLength?: number;
}

const TIME_SLICE_MS = 8;
const MAX_DESC = 400;

const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Normalise un nom de chaîne pour la correspondance (accents, casse, suffixes HD…). */
export function normalizeChannelName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/^[a-z]{2,3}\s*[|:-]\s*/, '') // préfixe pays "FR | "
    .replace(/\b(fhd|uhd|hd|sd|4k|hevc|h265|1080p?|720p?)\b/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXmlText(raw: string): string {
  let text = raw.trim();
  if (text.startsWith('<![CDATA[')) return text.slice(9, text.endsWith(']]>') ? -3 : undefined);
  if (text.indexOf('&') === -1) return text;
  text = text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : match;
    }
    return ENTITIES[code.toLowerCase()] ?? match;
  });
  return text;
}

/** "20240131203000 +0100" -> ms UTC. Renvoie NaN si invalide. */
export function parseXmltvDate(value: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-])?(\d{2})?(\d{2})?/.exec(value.trim());
  if (!m) return NaN;
  const [, y, mo, d, h, mi, s = '0', sign, oh = '0', om = '0'] = m;
  const utc = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s);
  const offset = (Number(oh) * 60 + Number(om)) * 60_000;
  return sign === '-' ? utc + offset : utc - offset;
}

function getAttribute(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`);
  const m = re.exec(tag);
  return m ? decodeXmlText(m[2] ?? m[3] ?? '') : undefined;
}

function getFirstElementText(block: string, tag: string): string | undefined {
  const open = block.indexOf(`<${tag}`);
  if (open === -1) return undefined;
  const contentStart = block.indexOf('>', open);
  if (contentStart === -1 || block[contentStart - 1] === '/') return undefined;
  const close = block.indexOf(`</${tag}>`, contentStart);
  if (close === -1) return undefined;
  return decodeXmlText(block.slice(contentStart + 1, close));
}

function getAllElementTexts(block: string, tag: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const open = block.indexOf(`<${tag}`, from);
    if (open === -1) return out;
    const contentStart = block.indexOf('>', open);
    const close = block.indexOf(`</${tag}>`, contentStart);
    if (contentStart === -1 || close === -1) return out;
    out.push(decodeXmlText(block.slice(contentStart + 1, close)));
    from = close;
  }
}

/** Machine à états indépendante de la source (texte ou réseau). */
export function createXmltvParser(options: XmltvParseOptions = {}) {
  const now = Date.now();
  const windowStart = now + (options.windowStartMs ?? -3 * 3_600_000);
  const windowEnd = now + (options.windowEndMs ?? 36 * 3_600_000);
  const maxDesc = options.maxDescriptionLength ?? MAX_DESC;
  const wantedIds = options.wantedChannelIds ? new Set(options.wantedChannelIds) : null;
  const wantedNames = options.wantedChannelNames;
  const filterChannels = !!(wantedIds && (wantedIds.size > 0 || (wantedNames?.size ?? 0) > 0));

  const programmes = new Map<string, EpgProgramme[]>();
  const channelIdsByName = new Map<string, string>();
  let count = 0;
  let buffer = '';

  function handleChannel(block: string) {
    const id = getAttribute(block, 'id');
    if (!id) return;
    for (const name of getAllElementTexts(block, 'display-name')) {
      const key = normalizeChannelName(name);
      if (!key) continue;
      if (!channelIdsByName.has(key)) channelIdsByName.set(key, id);
      // Chaîne de la playlist reconnue par son nom : on garde ses programmes.
      if (wantedIds && wantedNames?.has(key)) wantedIds.add(id);
    }
  }

  function handleProgramme(block: string) {
    const channel = getAttribute(block, 'channel');
    if (!channel) return;
    if (filterChannels && !wantedIds!.has(channel)) return;
    const start = parseXmltvDate(getAttribute(block, 'start') ?? '');
    const end = parseXmltvDate(getAttribute(block, 'stop') ?? '');
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= windowStart || start >= windowEnd) {
      return;
    }
    let description = getFirstElementText(block, 'desc');
    if (description && description.length > maxDesc) description = `${description.slice(0, maxDesc)}…`;
    const programme: EpgProgramme = {
      start,
      end,
      title: getFirstElementText(block, 'title') || 'Sans titre',
      description: description || undefined,
    };
    const list = programmes.get(channel);
    if (list) list.push(programme);
    else programmes.set(channel, [programme]);
    count++;
  }

  // Curseur dans le tampon : on ne recopie le reste qu'une fois par morceau reçu
  // (un slice par élément serait quadratique).
  let pos = 0;
  let nextProgramme = -2; // -2 = à recalculer
  let nextChannel = -2;

  /** Extrait l'élément complet suivant ; `false` quand il faut plus de données. */
  function drain(): boolean {
    if (nextProgramme === -2 || (nextProgramme !== -1 && nextProgramme < pos)) {
      nextProgramme = buffer.indexOf('<programme', pos);
    }
    if (nextChannel === -2 || (nextChannel !== -1 && nextChannel < pos)) {
      nextChannel = buffer.indexOf('<channel', pos);
    }
    if (nextProgramme === -1 && nextChannel === -1) {
      // Rien d'intéressant : ne garder qu'une petite fin (balise coupée en deux).
      pos = Math.max(pos, buffer.length - 16);
      return false;
    }
    const isChannel = nextChannel !== -1 && (nextProgramme === -1 || nextChannel < nextProgramme);
    const open = isChannel ? nextChannel : nextProgramme;
    const closeTag = isChannel ? '</channel>' : '</programme>';
    const close = buffer.indexOf(closeTag, open);
    if (close === -1) {
      pos = open; // élément incomplet : attendre la suite
      return false;
    }
    const block = buffer.slice(open, close + closeTag.length);
    pos = close + closeTag.length;
    if (isChannel) handleChannel(block);
    else handleProgramme(block);
    return true;
  }

  function compact() {
    buffer = buffer.slice(pos);
    pos = 0;
    nextProgramme = -2;
    nextChannel = -2;
  }

  let sliceStart = Date.now();
  async function maybeYield() {
    if (Date.now() - sliceStart >= TIME_SLICE_MS) {
      options.onProgress?.(count);
      await yieldToEventLoop();
      if (options.signal?.aborted) throw new NetworkError('aborted', 'Chargement annulé.');
      sliceStart = Date.now();
    }
  }

  return {
    async feed(chunk: string) {
      buffer += chunk;
      nextProgramme = nextProgramme === -1 ? -2 : nextProgramme; // le nouveau morceau peut en contenir
      nextChannel = nextChannel === -1 ? -2 : nextChannel;
      let processed = 0;
      while (drain()) {
        if (++processed % 64 === 0) await maybeYield();
      }
      compact();
      await maybeYield();
    },
    finish(): XmltvGuide {
      while (drain()) {
        /* vide le tampon */
      }
      buffer = '';
      for (const list of programmes.values()) list.sort((a, b) => a.start - b.start);
      options.onProgress?.(count);
      return { programmes, channelIdsByName };
    },
  };
}

/** Parse un XMLTV déjà en mémoire, sans bloquer l'UI. */
export async function parseXmltvText(text: string, options: XmltvParseOptions = {}) {
  const parser = createXmltvParser(options);
  const CHUNK = 256 * 1024;
  for (let i = 0; i < text.length; i += CHUNK) await parser.feed(text.slice(i, i + CHUNK));
  return parser.finish();
}

const XMLTV_TIMEOUT_MS = 180_000;

/** Télécharge et parse un guide XMLTV en streaming. */
export async function fetchAndParseXmltv(url: string, options: XmltvParseOptions = {}) {
  const timeout = createTimeoutSignal(XMLTV_TIMEOUT_MS, options.signal);
  try {
    const response = await fetch(url, { signal: timeout.signal });
    if (!response.ok) {
      throw new NetworkError('http', `Guide EPG indisponible (HTTP ${response.status}).`, response.status);
    }
    const parser = createXmltvParser(options);
    const reader = response.body?.getReader();
    if (reader) {
      const decoder = new TextDecoder('utf-8');
      let first = true;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (first) {
          first = false;
          // Signature gzip : fichier .gz servi sans Content-Encoding.
          if (value[0] === 0x1f && value[1] === 0x8b) {
            throw new NetworkError(
              'parse',
              'Guide EPG compressé (.gz) non pris en charge : utilisez l’URL du fichier .xml.',
            );
          }
        }
        await parser.feed(decoder.decode(value, { stream: true }));
      }
      await parser.feed(decoder.decode());
    } else {
      await parser.feed(await response.text());
    }
    return parser.finish();
  } catch (error) {
    throw toNetworkError(error, timeout.didTimeout(), options.signal?.aborted ?? false);
  } finally {
    timeout.cleanup();
  }
}
