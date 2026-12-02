/**
 * Parseur M3U / M3U8 incrémental.
 *
 * - Lit la réponse HTTP en streaming (expo/fetch + TextDecoder) : le fichier n'est
 *   jamais chargé d'un bloc ni découpé avec un split() géant.
 * - Rend la main à la boucle d'événements toutes les ~8 ms de travail, pour que
 *   l'UI (animations, D-Pad) reste fluide même sur des playlists de 100 000+ entrées.
 */
import { fetch } from 'expo/fetch';

import { createTimeoutSignal, NetworkError, normalizeBaseUrl, toNetworkError } from './http';
import type { ContentKind } from '@/types/models';
import { cleanDisplayName } from '@/utils/format';

export interface M3UEntry {
  /** Index dans la playlist (stable tant que le fichier ne change pas). */
  id: string;
  name: string;
  url: string;
  group: string;
  kind: ContentKind;
  tvgId?: string;
  tvgName?: string;
  logo?: string;
  duration: number;
}

export interface M3UParseResult {
  entries: M3UEntry[];
  /** Groupes dans leur ordre d'apparition. */
  groups: string[];
  /** URL du guide EPG déclarée dans l'en-tête (#EXTM3U url-tvg="…"). */
  epgUrl?: string;
}

export interface M3UParseOptions {
  signal?: AbortSignal;
  /** Appelé régulièrement avec le nombre d'entrées déjà lues. */
  onProgress?: (entryCount: number) => void;
}

export const UNCATEGORIZED_GROUP = 'Sans catégorie';

const TIME_SLICE_MS = 8;
const ATTRIBUTE_REGEX = /([A-Za-z0-9_-]+)="([^"]*)"/g;

const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Devine le type de contenu (utile pour les M3U générés par un serveur Xtream). */
function guessKind(url: string, group: string): ContentKind {
  if (/\/series\//i.test(url)) return 'series';
  if (/\/movie\//i.test(url)) return 'vod';
  if (/\.(mp4|mkv|avi|mov)(\?|$)/i.test(url)) {
    return /s[eé]ries?|saison|season/i.test(group) ? 'series' : 'vod';
  }
  return 'live';
}

const EXTINF_PREFIX = '#EXTINF:';
const ATTRIBUTE_LIKE = /[A-Za-z0-9_-]+="/;

/**
 * Sépare `#EXTINF:-1 attr="a,b" …,Titre` en attributs + titre : le nom de la
 * chaîne est ce qui suit la première virgule hors guillemets.
 * Repli si les guillemets sont déséquilibrés (playlists mal formées) : dernière
 * virgule dont la suite ne ressemble pas à un attribut.
 */
export function splitExtInf(line: string): { meta: string; title: string } {
  const start = EXTINF_PREFIX.length;
  let inQuotes = false;
  for (let i = start; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (c === 34 /* " */) inQuotes = !inQuotes;
    else if (c === 44 /* , */ && !inQuotes) {
      return { meta: line.slice(start, i), title: stripLeadingAttributes(line.slice(i + 1)) };
    }
  }
  const lastComma = line.lastIndexOf(',');
  if (lastComma >= start) {
    const tail = line.slice(lastComma + 1);
    if (!ATTRIBUTE_LIKE.test(tail)) return { meta: line.slice(start, lastComma), title: tail.trim() };
  }
  return { meta: line.slice(start), title: '' };
}

/** Certains générateurs répètent des attributs après la virgule : `,tvg-id="x",Nom`. */
function stripLeadingAttributes(title: string): string {
  const trimmed = title.trim();
  if (!ATTRIBUTE_LIKE.test(trimmed)) return trimmed;
  const match = /^(?:\s*[A-Za-z0-9_-]+="[^"]*")+\s*,?(.*)$/.exec(trimmed);
  return match ? match[1].trim() : trimmed;
}

/** Nom lisible tiré de l'URL (dernier segment sans extension), en dernier recours. */
function nameFromUrl(url: string): string {
  const path = url.split(/[?#]/)[0];
  const segment = decodeURIComponentSafe(path.slice(path.lastIndexOf('/') + 1));
  const name = cleanDisplayName(segment.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[_+]/g, ' '));
  return /^\d+$/.test(name) ? `Chaîne ${name}` : name;
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseAttributes(meta: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  ATTRIBUTE_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTRIBUTE_REGEX.exec(meta)) !== null) {
    attrs[match[1].toLowerCase()] = match[2];
  }
  return attrs;
}

interface PendingInfo {
  name: string;
  duration: number;
  tvgId?: string;
  tvgName?: string;
  logo?: string;
  group?: string;
}

/** Machine à états ligne par ligne, indépendante de la source (réseau ou texte). */
export function createM3UParser() {
  const entries: M3UEntry[] = [];
  const groups: string[] = [];
  const seenGroups = new Set<string>();
  let epgUrl: string | undefined;
  let pending: PendingInfo | null = null;
  let pendingGroup: string | undefined; // #EXTGRP

  function pushLine(rawLine: string) {
    const line = rawLine.trim();
    if (line.length === 0) return;

    if (line.charCodeAt(0) === 35 /* # */) {
      if (line.slice(0, EXTINF_PREFIX.length).toUpperCase() === EXTINF_PREFIX) {
        const { meta, title } = splitExtInf(line);
        const attrs = parseAttributes(meta);
        const duration = parseFloat(meta);
        pending = {
          // Nom après la virgule ; à défaut (absent / vide), l'attribut tvg-name.
          name: cleanDisplayName(title) || cleanDisplayName(attrs['tvg-name']),
          duration: Number.isFinite(duration) ? duration : -1,
          tvgId: attrs['tvg-id'] || undefined,
          tvgName: attrs['tvg-name'] || undefined,
          logo: attrs['tvg-logo'] || undefined,
          group: attrs['group-title'] || undefined,
        };
      } else if (line.startsWith('#EXTGRP:')) {
        pendingGroup = line.slice(8).trim() || undefined;
      } else if (line.startsWith('#EXTM3U')) {
        const attrs = parseAttributes(line);
        epgUrl = attrs['url-tvg'] || attrs['x-tvg-url'] || epgUrl;
      }
      // Autres directives (#EXTVLCOPT, #KODIPROP…) ignorées.
      return;
    }

    // Ligne d'URL : clôt l'entrée en cours.
    const info: PendingInfo | null = pending;
    const group = info?.group || pendingGroup || UNCATEGORIZED_GROUP;
    if (!seenGroups.has(group)) {
      seenGroups.add(group);
      groups.push(group);
    }
    entries.push({
      id: String(entries.length),
      name: info?.name || cleanDisplayName(info?.tvgName) || nameFromUrl(line) || `Chaîne ${entries.length + 1}`,
      url: line,
      group,
      kind: guessKind(line, group),
      tvgId: info?.tvgId,
      tvgName: info?.tvgName,
      logo: info?.logo,
      duration: info?.duration ?? -1,
    });
    pending = null;
    pendingGroup = undefined;
  }

  return {
    pushLine,
    get count() {
      return entries.length;
    },
    result: (): M3UParseResult => ({ entries, groups, epgUrl }),
  };
}

/**
 * Découpe un flux de texte en lignes et les passe au parseur, en rendant la main
 * régulièrement. `carry` conserve la ligne incomplète entre deux morceaux.
 */
function createLineFeeder(parser: ReturnType<typeof createM3UParser>, options: M3UParseOptions) {
  let carry = '';
  let lineCount = 0;
  let sliceStart = Date.now();

  async function maybeYield() {
    if (Date.now() - sliceStart >= TIME_SLICE_MS) {
      options.onProgress?.(parser.count);
      await yieldToEventLoop();
      if (options.signal?.aborted) throw new NetworkError('aborted', 'Chargement annulé.');
      sliceStart = Date.now();
    }
  }

  return {
    async feed(chunk: string) {
      const text = carry + chunk;
      let start = 0;
      let newline = text.indexOf('\n', start);
      while (newline !== -1) {
        parser.pushLine(text.slice(start, newline)); // trim() gère aussi \r
        start = newline + 1;
        newline = text.indexOf('\n', start);
        if (++lineCount % 512 === 0) await maybeYield();
      }
      carry = text.slice(start);
      await maybeYield();
    },
    flush() {
      if (carry) parser.pushLine(carry);
      carry = '';
      options.onProgress?.(parser.count);
    },
  };
}

/** Parse un contenu M3U déjà en mémoire, sans bloquer l'UI. */
export async function parseM3UText(
  text: string,
  options: M3UParseOptions = {},
): Promise<M3UParseResult> {
  const parser = createM3UParser();
  const feeder = createLineFeeder(parser, options);
  const CHUNK = 256 * 1024;
  for (let i = 0; i < text.length; i += CHUNK) {
    await feeder.feed(text.slice(i, i + CHUNK));
  }
  feeder.flush();
  return parser.result();
}

const M3U_TIMEOUT_MS = 120_000;

/** Télécharge et parse une playlist M3U en streaming. */
export async function fetchAndParseM3U(
  url: string,
  options: M3UParseOptions = {},
): Promise<M3UParseResult> {
  const timeout = createTimeoutSignal(M3U_TIMEOUT_MS, options.signal);
  try {
    const response = await fetch(normalizeBaseUrl(url), { signal: timeout.signal });
    if (!response.ok) {
      throw new NetworkError('http', `Erreur serveur (HTTP ${response.status}).`, response.status);
    }

    const parser = createM3UParser();
    const feeder = createLineFeeder(parser, options);
    const reader = response.body?.getReader();

    if (reader) {
      const decoder = new TextDecoder('utf-8');
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await feeder.feed(decoder.decode(value, { stream: true }));
      }
      await feeder.feed(decoder.decode());
    } else {
      // Repli si le streaming n'est pas disponible.
      await feeder.feed(await response.text());
    }
    feeder.flush();

    const result = parser.result();
    if (result.entries.length === 0) {
      throw new NetworkError('parse', 'Aucune chaîne trouvée : le fichier ne semble pas être une playlist M3U.');
    }
    return result;
  } catch (error) {
    throw toNetworkError(error, timeout.didTimeout(), options.signal?.aborted ?? false);
  } finally {
    timeout.cleanup();
  }
}
