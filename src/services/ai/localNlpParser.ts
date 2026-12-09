/**
 * Parseur de langage naturel local (français, hors-ligne) : repli quand l'IA
 * est injoignable (pas de réseau, quota, clé refusée). Produit les mêmes filtres
 * que Gemini à partir de règles : négations, périodes, notes, durées, acteurs,
 * thèmes (religion, espace, guerre…) avec leurs mots-clés et requêtes TMDB,
 * intentions « TV en direct ».
 */
import { describeFilters, EMPTY_AI_FILTERS, type AiContentType, type AiFilters, type AiGenre } from './aiFilters';
import { completeThemes, themesIn } from './aiThemes';
import type { ContentLanguage } from '../catalog/languageDetector';

/** Minuscules, sans accents, apostrophes et ponctuation → espaces. */
function plain(value: string): string {
  return ` ${value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’']/g, ' ')
    .replace(/[^a-z0-9+/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;
}

/** Mots-clés des genres dans une phrase (texte `plain`). */
const GENRE_WORDS: [AiGenre, RegExp][] = [
  ['horror', / (horreur|horrifiques?|epouvante|qui fait peur|qui font peur|peur|flippant(?:e|es|s)?|effrayant(?:e|es|s)?|gore|zombies?|slashers?)\b/],
  ['thriller', / (thrillers?|suspense|haletant(?:e|es|s)?)\b/],
  ['action', / (action|bagarres?|explosions?|arts martiaux|super heros?)\b/],
  ['adventure', / (aventures?)\b/],
  ['comedy', / (comedies?|comiques?|droles?|rigolos?|marrants?|humour|rire|fun)\b/],
  ['animation', / (animation|anime|animes|dessins? animes?|cartoons?)\b/],
  ['family', / (familial|familiale|familiaux|famille|tous publics?|pour toute la famille)\b/],
  ['kids', / (enfants?|gamins?|petits|jeunesse|kids?)\b/],
  ['documentary', / (documentaires?|docus?|reportages?)\b/],
  ['romance', / (romance|romantiques?|amour|love story)\b/],
  ['crime', / (polici(?:er|ere)s?|polars?|crimes?|gangsters?|mafia|enquetes?)\b/],
  ['scifi', / (science fiction|sf|sci fi|futuristes?|spatial|espace)\b/],
  ['fantasy', / (fantastiques?|fantasy|magie|magiques?)\b/],
  ['drama', / (drames?|dramatiques?|emouvant(?:e|es|s)?|emotion)\b/],
  ['history', / (historiques?|histoire vraie|biopics?|faits? reels?)\b/],
  ['war', / (guerre|militaires?)\b/],
  ['western', / (westerns?|cowboys?)\b/],
  ['mystery', / (mysteres?|mysterieu(?:x|se|ses))\b/],
  ['sport', / (sports?|sportifs?|foot|football|soccer|match|matchs|matches|ligue 1|ligue des champions|champions league|rugby|tennis|basket|nba|f1|formule 1|moto gp|cyclisme|tour de france|golf|boxe|ufc|mma|handball)\b/],
  ['news', / (infos?|informations?|actualites?|actu|news|journal|jt|journal televise|debat|politique)\b/],
  ['music', / (musique|musical|musicaux|concerts?|clips?)\b/],
];

/** Mots précis à chercher dans le programme EPG des chaînes. */
const EPG_WORDS: [RegExp, string][] = [
  [/ (foot|football|soccer)\b/, 'football'],
  [/ ligue 1\b/, 'Ligue 1'],
  [/ (ligue des champions|champions league)\b/, 'Ligue des champions'],
  [/ premier league\b/, 'Premier League'],
  [/ rugby\b/, 'rugby'],
  [/ tennis\b/, 'tennis'],
  [/ (basket|nba)\b/, 'basket'],
  [/ (f1|formule 1)\b/, 'Formule 1'],
  [/ moto gp\b/, 'MotoGP'],
  [/ (cyclisme|tour de france)\b/, 'cyclisme'],
  [/ (boxe|ufc|mma)\b/, 'boxe'],
  [/ handball\b/, 'handball'],
  [/ golf\b/, 'golf'],
  [/ (jt|journal|journal televise)\b/, 'journal'],
  [/ meteo\b/, 'météo'],
  [/ debat\b/, 'débat'],
];

const LIVE_INTENT = / (en direct|direct|live|chaines?|tv|tele|television|en ce moment|maintenant|actuellement|ce soir a la tele|match|matchs|jt|journal televise)\b/;
const SERIES_INTENT = / (series?|saisons?|episodes?|feuilletons?|sitcoms?)\b/;
const MOVIE_INTENT = / (films?|movies?|cinema|long metrage|longs metrages)\b/;

/** Fin d'une négation : ponctuation ou liaison vers un autre critère. */
const NEGATION = / (?:sans|pas de|pas d|pas trop de|pas trop d|aucun|aucune|evite|eviter|sauf|hors|excepte|pas du tout de|ni) ((?:(?!(?:et|mais|avec|qui|que|pour|en|du|des|de|d|un|une|le|la|les|bien|recent|recents|ancien|anciens|court|courts|moins|plus|apres|avant|depuis|entre|annees|note|notes)\b)[a-z0-9]+ ?){1,4})/g;

/** Langue demandée (« en arabe », « série turque », « film français », « en VF »…). */
const LANGUAGE_WORDS: [ContentLanguage, RegExp][] = [
  ['ar', / (arabe|arabes|arabic|egyptiens?|egyptiennes?|libanais|libanaises?|marocains?|marocaines?|algeriens?|algeriennes?|tunisiens?|tunisiennes?|syriens?|syriennes?|khaleeji)\b/],
  ['tr', / (turcs?|turques?|turkish)\b/],
  ['ko', / (coreens?|coreennes?|korean|k drama|kdrama)\b/],
  ['ja', / (japonais|japonaises?|japanese)\b/],
  ['hi', / (hindi|indiens?|indiennes?|bollywood)\b/],
  ['es', / (espagnols?|espagnoles?|spanish|hispaniques?|latinos?)\b/],
  ['en', / (anglais|anglaises?|english|americains?|americaines?|britanniques?)\b/],
  ['fr', / (francais|francaises?|french|vf|version francaise)\b/],
];

export function languageIn(text: string): ContentLanguage | null {
  return LANGUAGE_WORDS.find(([, re]) => re.test(text))?.[0] ?? null;
}

function genresIn(text: string): AiGenre[] {
  return GENRE_WORDS.filter(([, re]) => re.test(text)).map(([g]) => g);
}

const NUMBER_WORDS: Record<string, number> = { un: 1, une: 1, deux: 2, trois: 3, quatre: 4 };

/** « 2h », « 2 h 30 », « 1h30 », « 90 min », « deux heures ». */
function parseDuration(text: string): number | null {
  const m = /(?:moins d?e?|max(?:imum)?|pas plus d?e?|au plus|maxi|inferieure? a|sous les?) ?(\d{1,3}|un|une|deux|trois|quatre) ?(h|heures?|min|minutes?|mn)? ?(\d{1,2})?/.exec(text);
  if (!m) return null;
  const n = NUMBER_WORDS[m[1]] ?? Number(m[1]);
  const unit = m[2] ?? (n <= 4 ? 'h' : 'min');
  if (unit.startsWith('h')) return n * 60 + (m[3] ? Number(m[3]) : 0);
  return n >= 10 ? n : null;
}

function parseYears(text: string, now: number): { min: number | null; max: number | null } {
  let min: number | null = null;
  let max: number | null = null;
  const between = /entre (19\d{2}|20\d{2}) et (19\d{2}|20\d{2})/.exec(text);
  const decade = /annees? (19|20)?([0-9])0\b/.exec(text) ?? / (19|20)?([1-9])0s\b/.exec(text);
  const after = /(?:apres|depuis|a partir de|post|plus recent que) (19\d{2}|20\d{2})/.exec(text);
  const before = /(?:avant|anterieur a|plus ancien que) (19\d{2}|20\d{2})/.exec(text);
  const exact = /(?:de|en|sorti en|sortis en|annee) (19\d{2}|20\d{2})\b/.exec(text);
  if (between) {
    min = Number(between[1]);
    max = Number(between[2]);
  } else if (decade) {
    const digit = Number(decade[2]);
    const start = decade[1] ? Number(`${decade[1]}${digit}0`) : digit >= 3 ? 1900 + digit * 10 : 2000 + digit * 10;
    min = start;
    max = start + 9;
  } else {
    if (after) min = Number(after[1]) + (/apres|plus recent que/.test(after[0]) ? 1 : 0);
    if (before) max = Number(before[1]) - 1;
    if (!after && !before && exact) min = max = Number(exact[1]);
  }
  if (min === null && max === null) {
    if (/ (tout nouveaux?|toutes? nouvelles?|cette annee|tout juste sortis?|vient de sortir|derniere sortie|dernieres sorties)\b/.test(text)) min = now - 1;
    else if (/ (recents?|recentes?|nouveaux?|nouvelles?|nouveautes?|derniers? sortis?|actuels?|modernes?)\b/.test(text)) min = now - 3;
    else if (/ (vieux|vieilles?|anciens?|anciennes?|classiques?|retro|d autrefois|d epoque|cultes? des annees)\b/.test(text)) max = 1999;
  }
  return { min, max };
}

function parseRating(text: string): number | null {
  const explicit = /(?:note|notes|notee|notees|noter) (?:superieure? a |d au moins |minimum |minimale de |de plus de |au dessus de |\+ ?de |plus de |>= ?)?(\d(?:[.,]\d)?) ?(?:\/ ?10|sur 10)?/.exec(text) ?? / (\d(?:[.,]\d)?) ?(?:\/ ?10|sur 10)\b/.exec(text);
  if (explicit) {
    const n = Number(explicit[1].replace(',', '.'));
    if (n > 0 && n <= 10) return n;
  }
  if (/ (tres bien notes?|tres bien notees?|excellents?|excellentes?|chefs? d oeuvres?|incontournables?|meilleurs?|meilleures?|top|5 etoiles)\b/.test(text)) return 7.5;
  if (/ (bien notes?|bien notees?|bons?|bonnes?|cultes?|acclames?|primes?|oscarises?|de qualite|tres bons?)\b/.test(text)) return 7;
  return null;
}

/** Nom propre après « avec », « joué par », « de » (casse d'origine, ou 2 mots minuscules). */
function parseActor(original: string): string | null {
  const capitalised = /(?:^|\s)(?:avec|joué par|jouée par|joue par|starring|interprété par|réalisé par|de|par)\s+([A-ZÀ-Ý][A-Za-zÀ-ÿ'’.-]+(?:\s+(?:de |da |van |von |di |le |la |du )?[A-ZÀ-Ý][A-Za-zÀ-ÿ'’.-]+){1,3})/.exec(original);
  if (capitalised) return capitalised[1].trim();
  const lower = /(?:^|\s)(?:avec|joué par|jouée par|joue par|starring)\s+([a-zà-ÿ'-]{2,})\s+([a-zà-ÿ'-]{2,})(?:\s|$|[,.!?])/.exec(original.toLowerCase());
  if (!lower) return null;
  const words = [lower[1], lower[2]];
  const stop = /^(des|les|du|de|un|une|le|la|mes|ma|mon|ses|son|beaucoup|plein|peu|pas|ma|ta|toute|tout|tous|humour|action|suspense|enfants?|famille|amis?|sous|en|et|ou|mais|bien|tres|plus|moins|zombies?|robots?|super|dinosaures?|animaux|chiens?|chats?)$/;
  if (words.some((w) => stop.test(w))) return null;
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/** Titre entre guillemets ou après « intitulé / qui s'appelle ». */
function parseTitles(original: string): string[] {
  const quoted = [...original.matchAll(/["«“]\s*([^"»”]{2,50}?)\s*["»”]/g)].map((m) => m[1]);
  if (quoted.length) return quoted;
  const named = /(?:intitule|intitulee|qui s'appelle|qui s’appelle|nomme|nommee|titre)\s+([^,.;!?]{2,40})/i.exec(original);
  return named ? [named[1].trim()] : [];
}

/** Traduit une phrase en filtres, sans réseau. */
export function parseNaturalQuery(input: string, now = new Date().getFullYear()): AiFilters {
  const text = plain(input);
  let filters: AiFilters = {
    ...EMPTY_AI_FILTERS,
    includeGenres: [],
    excludeGenres: [],
    epgKeywords: [],
    titleKeywords: [],
    themes: [],
    searchTerms: [],
    tmdbKeywordQueries: [],
  };

  // 1. Négations : leurs genres sont exclus, puis retirés du texte analysé.
  let positive = text;
  for (const m of text.matchAll(NEGATION)) {
    const excluded = genresIn(` ${m[1]} `);
    if (excluded.length) {
      filters.excludeGenres.push(...excluded);
      positive = positive.replace(m[0], ' ');
    }
  }
  filters.excludeGenres = [...new Set(filters.excludeGenres)];

  // 2. Genres demandés.
  filters.includeGenres = genresIn(positive).filter((g) => !filters.excludeGenres.includes(g));
  // « Comédie familiale » : pas besoin d'imposer « jeunesse » en plus.
  if (filters.includeGenres.includes('family') && filters.includeGenres.includes('kids') && !/ (chaine|tv|direct)/.test(positive)) {
    filters.includeGenres = filters.includeGenres.filter((g) => g !== 'kids');
  }

  // 2 bis. Thèmes (religion, espace, guerre…) : mots-clés et requêtes TMDB via le dictionnaire.
  filters.themes = themesIn(positive).map((t) => t.label);

  // 3. Type de contenu.
  let type: AiContentType = 'all';
  if (MOVIE_INTENT.test(positive)) type = 'movie';
  else if (SERIES_INTENT.test(positive)) type = 'series';
  else if (LIVE_INTENT.test(positive) || filters.includeGenres.some((g) => g === 'sport' || g === 'news')) type = 'live';
  filters.contentType = type;

  // 4. Mots précis à chercher dans l'EPG (chaînes).
  if (type === 'live' || type === 'all') {
    filters.epgKeywords = [...new Set(EPG_WORDS.filter(([re]) => re.test(positive)).map(([, w]) => w))];
  }

  // 5. Période, note, durée (sans objet pour le direct).
  if (type !== 'live') {
    const years = parseYears(positive, now);
    filters.yearMin = years.min;
    filters.yearMax = years.max;
    filters.minRating = parseRating(positive);
    const duration = parseDuration(positive);
    if (duration) filters.maxDurationMinutes = duration;
    else if (/ (courts?|courtes?|pas trop longs?|pas trop longues?|rapides?|vite fait)\b/.test(positive)) filters.maxDurationMinutes = 100;
  }

  // 5 bis. Langue (« des films en arabe », « une série turque »).
  filters.language = languageIn(positive);

  // 6. Acteur / réalisateur, titres.
  filters.actorName = type === 'live' ? null : parseActor(input);
  filters.titleKeywords = parseTitles(input);

  filters = completeThemes(filters);
  filters.explanation = `Compris (hors-ligne) : ${describeFilters(filters)}.`;
  return filters;
}
