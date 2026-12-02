/**
 * Les titres IPTV sont « sales » : "FR - Inception (2010) [MULTI] 4K", "|FR| Dune: Part Two"…
 * Ces utilitaires extraient un titre exploitable pour la recherche TMDB et la
 * correspondance entre filmographie et playlist.
 */

const NOISE = /\b(multi|vf|vff|vfq|vostfr|vost|truefrench|french|subfrench|4k|uhd|fhd|hd|sd|hdr|hdr10|dolby|atmos|1080p?|720p?|2160p?|x264|x265|h264|h265|hevc|web(-?dl)?|bluray|bdrip|dvdrip|remux|imax)\b/gi;

export interface CleanTitle {
  title: string;
  year?: number;
}

export function cleanMediaTitle(raw: string): CleanTitle {
  let title = raw;
  // Nom de type « release » (Oppenheimer.2023.VOSTFR.1080p) : séparateurs -> espaces.
  // Uniquement sans espace, pour préserver « Mr. Robot » ou « S.W.A.T. ».
  if (!/\s/.test(title.trim()) && /[._]/.test(title)) title = title.replace(/[._]+/g, ' ');
  // Préfixes pays / bouquet : "FR - ", "FR: ", "|FR| ", "[FR] ", "EN| "
  title = title.replace(/^\s*(\|[^|]{1,6}\|\s*|\[[^\]]{1,6}\]\s*|[A-Z]{2,4}\s*[-:|]\s+)/, '');
  // Tags techniques retirés AVANT l'année ("2023 VOSTFR 1080p" -> "2023").
  title = title
    .replace(NOISE, ' ')
    .replace(/\[\s*\]|\(\s*\)/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  let year: number | undefined;
  const yearMatch = /[([\s-](19\d{2}|20\d{2})[)\]]?\s*(?:[-|[].*)?$/.exec(title) ?? /\((19\d{2}|20\d{2})\)/.exec(title);
  if (yearMatch) {
    year = Number(yearMatch[1]);
    title = title.slice(0, yearMatch.index);
  }
  title = title
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(NOISE, ' ')
    .replace(/[_.]+/g, ' ')
    .replace(/\s*[-|:]\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return { title: title || raw.trim(), year };
}

/** Forme comparable d'un titre ou d'un nom : sans accents, ponctuation ni articles. */
export function normalizeForMatch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/^(the|le|la|les|l')\s*/, '')
    .replace(/[^a-z0-9]+/g, '');
}

/** "Brad Pitt, Angelina Jolie,Morgan Freeman" -> noms individuels. */
export function splitPeople(value: string | null | undefined): string[] {
  if (!value) return [];
  return value
    .split(/\s*[,;/]\s*/)
    .map((n) => n.trim())
    .filter((n) => n.length > 1 && n.length < 60);
}

/** Année depuis "2010-07-16", "2010" ou un nombre. */
export function parseYear(value: unknown): number | undefined {
  const m = /(19\d{2}|20\d{2})/.exec(String(value ?? ''));
  return m ? Number(m[1]) : undefined;
}

/** "01:52:10", "112 min", "112" -> minutes. */
export function parseDurationMinutes(value: unknown, seconds?: unknown): number | undefined {
  const secs = Number(seconds);
  if (Number.isFinite(secs) && secs > 0) return Math.round(secs / 60);
  const text = String(value ?? '').trim();
  if (!text) return undefined;
  const hms = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (hms) return Number(hms[1]) * 60 + Number(hms[2]);
  const n = parseInt(text, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function formatDuration(minutes: number | undefined): string | undefined {
  if (!minutes) return undefined;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`;
}
