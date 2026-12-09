/**
 * Langue d'un contenu IPTV (film, série, chaîne), combinant :
 * 1. les tags du nom et de la catégorie IPTV (`[AR]`, `|AR|`, `AR -`, `ARABIC`,
 *    `SHAHID`, `MBC`, `TRUEFRENCH`, `VF`, `MULTI`, `TURK`…) ;
 * 2. la langue originale TMDB (`original_language`) quand elle est connue.
 *
 * Les tags priment : `[FR]` sur un film arabe désigne une version doublée en
 * français. Sans tag, la langue originale TMDB fait foi. `VOSTFR` signale une
 * version originale sous-titrée : il n'impose pas le français (langue = VO).
 */

export const CONTENT_LANGUAGES = ['fr', 'ar', 'en', 'es', 'tr', 'ko', 'ja', 'hi'] as const;
export type ContentLanguage = (typeof CONTENT_LANGUAGES)[number];

export const LANGUAGE_LABELS: Record<ContentLanguage, string> = {
  fr: '🇫🇷 Français',
  ar: '🇸🇦 Arabe',
  en: '🇬🇧 Anglais',
  es: '🇪🇸 Espagnol',
  tr: '🇹🇷 Turc',
  ko: '🇰🇷 Coréen',
  ja: '🇯🇵 Japonais',
  hi: '🇮🇳 Hindi',
};

/** Nom court sans drapeau (« en arabe »). */
export const LANGUAGE_NAMES: Record<ContentLanguage, string> = {
  fr: 'français',
  ar: 'arabe',
  en: 'anglais',
  es: 'espagnol',
  tr: 'turc',
  ko: 'coréen',
  ja: 'japonais',
  hi: 'hindi',
};

export const isContentLanguage = (v: unknown): v is ContentLanguage =>
  typeof v === 'string' && (CONTENT_LANGUAGES as readonly string[]).includes(v);

/** Codes courts : reconnus seulement sous forme de tag (`[AR]`, `|AR|`, `AR -` en tête, mot seul de catégorie). */
const SHORT_CODES: Record<string, ContentLanguage> = {
  FR: 'fr',
  FRA: 'fr',
  VF: 'fr',
  VFF: 'fr',
  VFQ: 'fr',
  VF2: 'fr',
  QC: 'fr',
  AR: 'ar',
  ARA: 'ar',
  KSA: 'ar',
  EN: 'en',
  ENG: 'en',
  UK: 'en',
  US: 'en',
  USA: 'en',
  ES: 'es',
  ESP: 'es',
  SPA: 'es',
  LAT: 'es',
  TR: 'tr',
  TUR: 'tr',
  KR: 'ko',
  KOR: 'ko',
  JP: 'ja',
  JPN: 'ja',
  JAP: 'ja',
  IN: 'hi',
  HIN: 'hi',
};

/** Mots non ambigus, reconnus n'importe où dans le nom ou la catégorie (texte sans accents, majuscules). */
const WORDS: [RegExp, ContentLanguage][] = [
  [/\b(FRENCH|TRUEFRENCH|FRANCAIS|FRANCAISE|FRANCE)\b/, 'fr'],
  [/\b(ARABIC|ARABE|ARABES|ARAB|ARABIA|SHAHID|MBC\d*|ROTANA|OSN|AFLAM|MOSALSALAT|MASRAHIYAT|ALWAN|ART ?AFLAM|KHALEEJI|EGYPT|EGYPTE|EGYPTIAN|MAGHREB|MAROC|ALGERIE|TUNISIE|LIBAN|SYRIA|SYRIE)\b/, 'ar'],
  [/[؀-ۿ]/, 'ar'],
  [/\b(ENGLISH|ANGLAIS|AMERICAN)\b/, 'en'],
  [/\b(SPANISH|ESPANOL|ESPAGNOL|CASTELLANO|LATINO|HISPANO)\b/, 'es'],
  [/\b(TURK|TURKISH|TURKCE|TURC|TURQUE|TURQUES|DIZI|DIZILER)\b/, 'tr'],
  [/\b(KOREAN|COREEN|COREENNE|K ?DRAMA|KDRAMA)\b/, 'ko'],
  [/\b(JAPANESE|JAPONAIS|JAPONAISE|J ?DRAMA)\b/, 'ja'],
  [/\b(HINDI|BOLLYWOOD|INDIAN|INDIEN|INDIENNE|TAMIL|TELUGU|DESI)\b/, 'hi'],
];

/**
 * Marqueurs indiens / pakistanais, prioritaires sur tout préfixe IPTV : `|AR| INDIA`
 * ou `AR - BOLLYWOOD` désignent du contenu indien (jamais classé arabe).
 */
const INDIAN = /\b(INDIA|INDIAN|INDE|INDIEN|INDIENNE|INDIENS|HINDI|BOLLYWOOD|TOLLYWOOD|KOLLYWOOD|TAMIL|TELUGU|MALAYALAM|KANNADA|PUNJABI|PAKISTAN|PAKISTANI|URDU|DESI)\b/;

/** Langues originales TMDB du sous-continent indien, regroupées sous `hi`. */
const INDIAN_ORIGINALS = new Set(['hi', 'ta', 'te', 'ml', 'kn', 'pa', 'ur', 'bn', 'mr', 'gu', 'or', 'as']);

/**
 * Code `original_language` TMDB normalisé : minuscules, langues indiennes → `hi`.
 * Les autres codes (`it`, `zh`…) sont conservés : connus, donc discriminants.
 */
export function normalizeOriginalLanguage(code?: string | null): string | null {
  const c = code?.trim().toLowerCase();
  if (!c || c === 'xx') return null;
  return INDIAN_ORIGINALS.has(c) ? 'hi' : c;
}

const MULTI = /\b(MULTI|MULTI ?AUDIO|MULTISUB|DUAL ?AUDIO)\b/;

/** Majuscules, sans accents (l'arabe est conservé). */
const upper = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase();

/** Tags courts : `[AR]`, `(AR)`, `|AR|`, `AR -` / `AR:` / `AR|` en tête, `- AR` en fin, ou texte réduit au code. */
function shortTags(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/[[(|]\s*([A-Z]{2,3}\d?)\s*[\])|]/g)) out.push(m[1]);
  const head = /^\s*([A-Z]{2,3}\d?)\s*[-:|•]/.exec(text);
  if (head) out.push(head[1]);
  const tail = /[-|•]\s*([A-Z]{2,3}\d?)\s*$/.exec(text);
  if (tail) out.push(tail[1]);
  const alone = /^\s*([A-Z]{2,3}\d?)\s*$/.exec(text);
  if (alone) out.push(alone[1]);
  // Catégorie « AR FILMS 2024 » / « FR SERIES » : code isolé en premier mot.
  const firstWord = /^\s*([A-Z]{2,3})\s+[A-Z]/.exec(text);
  if (firstWord && SHORT_CODES[firstWord[1]] && firstWord[1] !== 'IN' && firstWord[1] !== 'US') out.push(firstWord[1]);
  return out;
}

export interface LanguageSignals {
  /** Langues annoncées par les tags IPTV. */
  tags: Set<ContentLanguage>;
  /** `MULTI` : plusieurs pistes audio (français + VO en général). */
  multi: boolean;
  /** VO sous-titrée (`VOSTFR`, `VOST`). */
  subtitled: boolean;
}

const signalsCache = new Map<string, LanguageSignals>();
const MAX_CACHE = 20_000;

/** Langues annoncées par un ou plusieurs textes IPTV (nom brut, nom de catégorie). */
export function languageSignals(...texts: (string | null | undefined)[]): LanguageSignals {
  const cacheKey = texts.join('\u0001');
  const cached = signalsCache.get(cacheKey);
  if (cached) return cached;
  const tags = new Set<ContentLanguage>();
  let multi = false;
  let subtitled = false;
  let indian = false;
  for (const raw of texts) {
    if (!raw) continue;
    const text = upper(raw);
    for (const code of shortTags(text)) {
      const lang = SHORT_CODES[code];
      if (lang) tags.add(lang);
    }
    for (const [re, lang] of WORDS) if (re.test(text)) tags.add(lang);
    if (MULTI.test(text)) multi = true;
    if (/\bVOST(FR)?\b|\bSUBFRENCH\b/.test(text)) subtitled = true;
    if (INDIAN.test(text)) indian = true;
  }
  // Contenu indien : le préfixe `AR` du fournisseur (ou d'une catégorie) ne vaut pas langue arabe.
  if (indian) {
    tags.delete('ar');
    tags.add('hi');
  }
  const result = { tags, multi, subtitled };
  if (signalsCache.size > MAX_CACHE) signalsCache.clear();
  signalsCache.set(cacheKey, result);
  return result;
}

/**
 * Langues audio probables : tags IPTV d'abord (`MULTI` ajoute le français et la
 * VO), sinon langue originale TMDB.
 */
export function detectLanguages(
  signals: LanguageSignals,
  originalLanguage?: string | null,
): Set<ContentLanguage> {
  const normalized = normalizeOriginalLanguage(originalLanguage);
  const original = isContentLanguage(normalized) ? normalized : null;
  const out = new Set(signals.tags);
  if (signals.multi) {
    out.add('fr');
    if (original) out.add(original);
  }
  if (out.size === 0 && original) out.add(original);
  return out;
}

/**
 * Le contenu est-il disponible dans cette langue ? Correspondance stricte
 * (langue détectée === langue choisie), langue inconnue : écarté.
 * Langue originale TMDB connue et différente : écarté (ex. `hi`, `ta`, `en`
 * avec le filtre `ar`), sauf pour le français où les versions doublées (VF)
 * sont la norme des catalogues IPTV.
 */
export function matchesLanguage(
  signals: LanguageSignals,
  language: ContentLanguage,
  originalLanguage?: string | null,
): boolean {
  const original = normalizeOriginalLanguage(originalLanguage);
  if (original && language !== 'fr' && original !== language) return false;
  return detectLanguages(signals, original).has(language);
}
