/**
 * Analyse « intelligente » d'un texte collé (presse-papiers, e-mail du
 * fournisseur, formulaire envoyé depuis le téléphone) pour pré-remplir
 * l'ajout d'une playlist.
 *
 * Reconnaît :
 *  - http://serveur:port/get.php?username=U&password=P&type=m3u_plus
 *  - http://serveur:port/player_api.php?username=U&password=P
 *  - http://serveur:port/xmltv.php?username=U&password=P  (→ guide XMLTV)
 *  - http://serveur:port/live/U/P/123.ts (URL de flux Xtream)
 *  - « Serveur : … / Utilisateur : … / Mot de passe : … » en texte libre
 *  - une URL M3U quelconque et/ou une URL de guide XMLTV (.xml, .xml.gz…)
 */

export interface ParsedPlaylistLink {
  /** Identifiants Xtream complets détectés. */
  xtream?: { server: string; username: string; password: string };
  /** URL M3U (pour un compte Xtream : le get.php d'origine). */
  m3uUrl?: string;
  /** URL du guide XMLTV. */
  epgUrl?: string;
  /** Le lien collé était un xmltv.php Xtream : activer le guide complet. */
  useXmltv?: boolean;
}

const URL_RE = /https?:\/\/[^\s"'<>]+/gi;
const XTREAM_ENDPOINT_RE = /^(.*?)\/(get|player_api|xmltv|panel_api)\.php$/i;
const STREAM_PATH_RE = /^\/(?:live|movie|series|timeshift\/\d+\/[^/]+)?\/?([^/]+)\/([^/]+)\/[^/]+$/i;
const EPG_HINT_RE = /(\.xml(\.gz)?$|\/epg\b|xmltv)/i;

const safeDecode = (value: string) => {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value;
  }
};

/** Découpe une URL sans dépendre de `URL` (incomplet sous React Native). */
function splitUrl(raw: string) {
  const url = raw.replace(/[),.;]+$/, ''); // ponctuation collée en fin de phrase
  const match = /^(https?:\/\/[^/?#]+)([^?#]*)(?:\?([^#]*))?/i.exec(url);
  if (!match) return null;
  const query: Record<string, string> = {};
  for (const pair of (match[3] ?? '').split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const key = safeDecode(eq < 0 ? pair : pair.slice(0, eq)).toLowerCase();
    query[key] = eq < 0 ? '' : safeDecode(pair.slice(eq + 1));
  }
  return { url, origin: match[1], path: match[2] || '/', query };
}

/** Lignes « clé : valeur » des e-mails de fournisseurs IPTV. */
function parseLabeledText(text: string) {
  const pick = (re: RegExp) => re.exec(text)?.[1]?.trim();
  return {
    server: pick(/(?:^|\n)\s*(?:url|host|server|serveur|portal|dns)[^:=\n]*[:=]\s*(\S+)/i),
    username: pick(/(?:^|\n)\s*(?:user(?:name)?|utilisateur|identifiant|login)[^:=\n]*[:=]\s*(\S+)/i),
    password: pick(/(?:^|\n)\s*(?:pass(?:word)?|mot de passe|mdp)[^:=\n]*[:=]\s*(\S+)/i),
  };
}

export function parsePlaylistLink(text: string): ParsedPlaylistLink | null {
  const input = text.trim();
  if (!input) return null;
  const result: ParsedPlaylistLink = {};

  for (const raw of input.match(URL_RE) ?? []) {
    const parts = splitUrl(raw);
    if (!parts) continue;
    const { url, origin, path, query } = parts;

    const endpoint = XTREAM_ENDPOINT_RE.exec(path);
    if (endpoint && query.username && query.password !== undefined) {
      const server = origin + endpoint[1];
      result.xtream ??= { server, username: query.username, password: query.password };
      const kind = endpoint[2].toLowerCase();
      if (kind === 'xmltv') {
        result.epgUrl ??= url;
        result.useXmltv = true;
      } else if (kind === 'get') {
        result.m3uUrl ??= url;
      }
      continue;
    }

    if (EPG_HINT_RE.test(path)) {
      result.epgUrl ??= url;
      continue;
    }

    const stream = STREAM_PATH_RE.exec(path);
    if (stream && /\.(ts|m3u8|mp4|mkv|avi)$/i.test(path) && !result.xtream) {
      result.xtream = { server: origin, username: safeDecode(stream[1]), password: safeDecode(stream[2]) };
      continue;
    }

    result.m3uUrl ??= url;
  }

  if (!result.xtream) {
    const labeled = parseLabeledText(input);
    if (labeled.server && labeled.username && labeled.password) {
      const server = /^https?:\/\//i.test(labeled.server) ? labeled.server : `http://${labeled.server}`;
      result.xtream = {
        server: server.replace(/\/+$/, ''),
        username: labeled.username,
        password: labeled.password,
      };
      // L'URL « serveur » ne doit pas être prise pour une playlist M3U.
      if (result.m3uUrl && result.m3uUrl.replace(/\/+$/, '') === result.xtream.server) {
        delete result.m3uUrl;
      }
    }
  }

  return result.xtream || result.m3uUrl || result.epgUrl ? result : null;
}

/** Valeurs à injecter dans le formulaire d'ajout. */
export interface PlaylistPrefill {
  tab: 'xtream' | 'm3u';
  name?: string;
  server?: string;
  username?: string;
  password?: string;
  useXmltv?: boolean;
  m3uUrl?: string;
  epgUrl?: string;
}

/**
 * Choisit l'onglet : Xtream dès que des identifiants sont détectés (plus
 * riche : catégories, EPG, état du compte), sauf préférence explicite M3U.
 */
export function toPrefill(parsed: ParsedPlaylistLink, preferred?: 'xtream' | 'm3u'): PlaylistPrefill {
  const asM3u = !parsed.xtream || (preferred === 'm3u' && !!parsed.m3uUrl);
  if (asM3u) {
    return { tab: 'm3u', m3uUrl: parsed.m3uUrl, epgUrl: parsed.epgUrl };
  }
  const { server, username, password } = parsed.xtream!;
  return {
    tab: 'xtream',
    server,
    username,
    password,
    useXmltv: parsed.useXmltv,
    m3uUrl: parsed.m3uUrl,
    epgUrl: parsed.epgUrl,
  };
}

/** Résumé lisible de ce qui a été reconnu (sans afficher le mot de passe). */
export function describePrefill(prefill: PlaylistPrefill): string {
  if (prefill.tab === 'xtream') {
    const parts = ['serveur', 'utilisateur', 'mot de passe'];
    if (prefill.useXmltv) parts.push('guide XMLTV');
    return `Xtream détecté : ${parts.join(', ')} pré-remplis.`;
  }
  const parts = [prefill.m3uUrl ? 'URL M3U' : null, prefill.epgUrl ? 'guide XMLTV' : null].filter(Boolean);
  return `M3U détecté : ${parts.join(' et ')} pré-rempli${parts.length > 1 ? 's' : ''}.`;
}
