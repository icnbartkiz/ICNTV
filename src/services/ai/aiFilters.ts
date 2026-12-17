import { isContentLanguage, LANGUAGE_LABELS, LANGUAGE_NAMES, type ContentLanguage } from '../catalog/languageDetector';

/**
 * Filtres de recherche produits par l'IA (Gemini) ou par le parseur local, puis
 * appliqués au catalogue autorisé du profil. Vocabulaire de genres fermé, pour
 * que l'IA et le parseur hors-ligne parlent la même langue.
 */

export type AiContentType = 'all' | 'movie' | 'series' | 'live';

/** Ordre des films / séries : pertinence (défaut), note décroissante ou année décroissante. */
export const AI_SORT_BY = ['relevance', 'rating', 'year'] as const;
export type AiSortBy = (typeof AI_SORT_BY)[number];

export const AI_GENRES = [
  'action',
  'adventure',
  'animation',
  'comedy',
  'crime',
  'documentary',
  'drama',
  'family',
  'fantasy',
  'history',
  'horror',
  'kids',
  'music',
  'mystery',
  'news',
  'romance',
  'scifi',
  'sport',
  'thriller',
  'war',
  'western',
] as const;

export type AiGenre = (typeof AI_GENRES)[number];

export const AI_GENRE_LABELS: Record<AiGenre, string> = {
  action: 'Action',
  adventure: 'Aventure',
  animation: 'Animation',
  comedy: 'Comédie',
  crime: 'Policier',
  documentary: 'Documentaire',
  drama: 'Drame',
  family: 'Famille',
  fantasy: 'Fantastique',
  history: 'Histoire',
  horror: 'Horreur',
  kids: 'Jeunesse',
  music: 'Musique',
  mystery: 'Mystère',
  news: 'Infos',
  romance: 'Romance',
  scifi: 'Science-fiction',
  sport: 'Sport',
  thriller: 'Thriller',
  war: 'Guerre',
  western: 'Western',
};

/**
 * Motifs reconnus dans les genres TMDB / playlist, les noms de catégories, les
 * noms de chaînes et les programmes EPG (FR + EN, texte sans accents).
 */
export const AI_GENRE_PATTERNS: Record<AiGenre, RegExp> = {
  action: /\baction|arts? martiaux|martial|super ?hero|marvel/i,
  adventure: /aventure|adventure/i,
  animation: /animation|anime\b|dessins? animes?|cartoon|pixar|dreamworks/i,
  comedy: /comed|comedy|humou?r|sitcom|parodie|comique/i,
  crime: /policier|crime|polar|gangster|mafia|criminel|enquete|detective/i,
  documentary: /document|\bdocu|reportage|nature|discovery|national geographic|nat ?geo|planete|ushuaia|histoire tv/i,
  drama: /drame|drama|melodrame|biopic|biograph/i,
  family: /famil|disney|pixar|tous publics?/i,
  fantasy: /fantastique|fantasy|magie|heroic|surnaturel|supernatural/i,
  history: /histoire|history|historique|historical|biopic/i,
  horror: /horr|epouvante|slasher|zombie|terreur|gore|frisson/i,
  kids: /\bkids?\b|enfant|jeunesse|junior|gulli|tiji|canal j|piwi|boomerang|nickelodeon|cartoon|disney|baby|toon/i,
  music: /musi[cq]|concert|clip|\bmtv\b|mcm|trace|nrj|mezzo|\bhits?\b|radio/i,
  mystery: /myst[e]?re|mystery|suspense/i,
  news: /\binfos?\b|information|actualites?|\bnews\b|journal|\bjt\b|bfm|cnews|lci|franceinfo|euronews|france 24|cnn|bbc news|al jazeera|sky news|i24/i,
  romance: /romance|romanti|amour|love/i,
  scifi: /science ?fiction|sci ?fi|\bsf\b|futur|espace|space|cyberpunk/i,
  sport: /sport|foot|soccer|ligue 1|ligue des champions|champions league|premier league|liga\b|serie a|bundesliga|rugby|tennis|basket|nba|\bf1\b|formule 1|moto ?gp|cyclisme|golf|boxe|ufc|mma|handball|bein|rmc sport|eurosport|canal\+? sport|dazn|match/i,
  thriller: /thriller|suspense/i,
  war: /guerre|\bwar\b|militaire|military/i,
  western: /western|cowboy/i,
};

/**
 * Genres TMDB équivalents (identifiants stables de l'API), pour
 * `/discover/movie` et `/discover/tv`. Absent : genre sans équivalent.
 */
export const AI_GENRE_TMDB_IDS: Record<AiGenre, { movie?: number; tv?: number }> = {
  action: { movie: 28, tv: 10759 },
  adventure: { movie: 12, tv: 10759 },
  animation: { movie: 16, tv: 16 },
  comedy: { movie: 35, tv: 35 },
  crime: { movie: 80, tv: 80 },
  documentary: { movie: 99, tv: 99 },
  drama: { movie: 18, tv: 18 },
  family: { movie: 10751, tv: 10751 },
  fantasy: { movie: 14, tv: 10765 },
  history: { movie: 36 },
  horror: { movie: 27 },
  kids: { tv: 10762 },
  music: { movie: 10402 },
  mystery: { movie: 9648, tv: 9648 },
  news: { tv: 10763 },
  romance: { movie: 10749 },
  scifi: { movie: 878, tv: 10765 },
  sport: {},
  thriller: { movie: 53 },
  war: { movie: 10752, tv: 10768 },
  western: { movie: 37, tv: 37 },
};

/** Genres AI correspondant à des identifiants de genres TMDB. */
export function genresFromTmdbIds(ids: readonly number[] | undefined): Set<AiGenre> {
  const out = new Set<AiGenre>();
  if (!ids?.length) return out;
  for (const g of AI_GENRES) {
    const { movie, tv } = AI_GENRE_TMDB_IDS[g];
    if ((movie !== undefined && ids.includes(movie)) || (tv !== undefined && ids.includes(tv))) out.add(g);
  }
  return out;
}

/** Genres « TV en direct » : orientent une recherche vers les chaînes. */
export const LIVE_GENRES: ReadonlySet<AiGenre> = new Set(['sport', 'news', 'kids', 'music', 'documentary']);

export interface AiFilters {
  contentType: AiContentType;
  includeGenres: AiGenre[];
  excludeGenres: AiGenre[];
  actorName: string | null;
  yearMin: number | null;
  yearMax: number | null;
  /** Note minimale sur 10. */
  minRating: number | null;
  maxDurationMinutes: number | null;
  /** Langue audio demandée (`ar`, `fr`…), `null` : toutes. */
  language: ContentLanguage | null;
  /** Mots recherchés dans le programme en cours des chaînes. */
  epgKeywords: string[];
  /** Mots recherchés dans les titres / noms de chaînes. */
  titleKeywords: string[];
  /** Thèmes explicites, lisibles (« Religion », « Histoire »). */
  themes: string[];
  /** Mots-clés et synonymes FR + EN (8 à 12 de l'IA, complétés par le dictionnaire) pour le matching titre / catégorie / synopsis. */
  searchTerms: string[];
  /** 1 à 3 mots-clés anglais courts pour `/search/keyword` TMDB. */
  tmdbKeywordQueries: string[];
  /**
   * Titres exacts (titre français ET titre original anglais, 12 au plus)
   * identifiés par l'IA quand la demande décrit une intrigue, une scène ou un
   * thème sans nommer l'œuvre. Niveau 1 de la fusion : affichés en tête.
   */
  suggestedTitles: string[];
  /** 3 à 6 mots-clés essentiels de l'intrigue (FR + EN), cherchés dans le synopsis local (niveau 2). */
  plotKeywords: string[];
  /** Phrase courte (FR) expliquant ce qui a été compris. */
  explanation: string;
  /** Ordre des films / séries (« les mieux notés » = rating, « les plus récents » = year). */
  sortBy: AiSortBy;
}

export const EMPTY_AI_FILTERS: AiFilters = {
  contentType: 'all',
  includeGenres: [],
  excludeGenres: [],
  actorName: null,
  yearMin: null,
  yearMax: null,
  minRating: null,
  maxDurationMinutes: null,
  language: null,
  epgKeywords: [],
  titleKeywords: [],
  themes: [],
  searchTerms: [],
  tmdbKeywordQueries: [],
  suggestedTitles: [],
  plotKeywords: [],
  explanation: '',
  sortBy: 'relevance',
};

const CONTENT_TYPES: readonly AiContentType[] = ['all', 'movie', 'series', 'live'];
const isGenre = (v: unknown): v is AiGenre => typeof v === 'string' && (AI_GENRES as readonly string[]).includes(v);

const plainLabel = (v: string) =>
  v
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, '');

/** Libellés FR / EN tolérés en plus des identifiants (« Histoire », « Science-Fiction », « Concert »…). */
const GENRE_ALIASES: Record<string, AiGenre> = {
  ...Object.fromEntries(AI_GENRES.map((g) => [plainLabel(AI_GENRE_LABELS[g]), g])),
  aventure: 'adventure',
  comedie: 'comedy',
  documentaire: 'documentary',
  drame: 'drama',
  famille: 'family',
  familial: 'family',
  fantastique: 'fantasy',
  histoire: 'history',
  historique: 'history',
  horreur: 'horror',
  jeunesse: 'kids',
  enfants: 'kids',
  musique: 'music',
  concert: 'music',
  mystere: 'mystery',
  infos: 'news',
  information: 'news',
  sciencefiction: 'scifi',
  policier: 'crime',
  guerre: 'war',
};

/** Identifiant de genre depuis un identifiant ou un libellé normalisé. */
export function toGenre(v: unknown): AiGenre | null {
  if (typeof v !== 'string') return null;
  const lower = v.trim().toLowerCase();
  if (isGenre(lower)) return lower;
  return GENRE_ALIASES[plainLabel(v)] ?? null;
}

function toNumber(v: unknown, min: number, max: number): number | null {
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null;
  return Math.min(max, Math.max(min, n));
}

function toStrings(v: unknown, max = 8): string[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of v) {
    if (typeof raw !== 'string') continue;
    const s = raw.trim();
    const key = s.toLowerCase();
    if (s.length < 2 || s.length >= 60 || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out.slice(0, max);
}

/** Majuscule initiale (« religion » → « Religion »). */
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Valide et normalise une réponse JSON (IA) : tout champ invalide est ignoré. */
export function sanitizeAiFilters(raw: unknown): AiFilters {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const genres = (v: unknown) => [...new Set(Array.isArray(v) ? v.map(toGenre).filter((g): g is AiGenre => g !== null) : [])];
  const contentType = CONTENT_TYPES.includes(o.contentType as AiContentType) ? (o.contentType as AiContentType) : 'all';
  const exclude = genres(o.excludeGenres);
  const year = new Date().getFullYear() + 1;
  let yearMin = toNumber(o.yearMin, 1900, year);
  let yearMax = toNumber(o.yearMax, 1900, year);
  if (yearMin && yearMax && yearMin > yearMax) [yearMin, yearMax] = [yearMax, yearMin];
  const actor = typeof o.actorName === 'string' ? o.actorName.trim() : '';
  return {
    contentType,
    includeGenres: genres(o.includeGenres).filter((g) => !exclude.includes(g)),
    excludeGenres: exclude,
    actorName: actor.length > 1 && actor.length < 60 ? actor : null,
    yearMin: yearMin && Math.round(yearMin),
    yearMax: yearMax && Math.round(yearMax),
    minRating: toNumber(o.minRating, 1, 10),
    maxDurationMinutes: toNumber(o.maxDurationMinutes, 10, 600),
    language: typeof o.language === 'string' && isContentLanguage(o.language.trim().toLowerCase())
      ? (o.language.trim().toLowerCase() as ContentLanguage)
      : null,
    epgKeywords: toStrings(o.epgKeywords),
    titleKeywords: toStrings(o.titleKeywords),
    themes: toStrings(o.themes, 4).map(capitalize),
    searchTerms: toStrings(o.searchTerms, 24).map((t) => t.toLowerCase()),
    tmdbKeywordQueries: toStrings(o.tmdbKeywordQueries, 3).map((t) => t.toLowerCase()),
    suggestedTitles: toStrings(o.suggestedTitles, 12),
    plotKeywords: toStrings(o.plotKeywords, 6).map((t) => t.toLowerCase()),
    explanation: typeof o.explanation === 'string' ? o.explanation.trim().slice(0, 300) : '',
    sortBy: (AI_SORT_BY as readonly unknown[]).includes(o.sortBy) ? (o.sortBy as AiSortBy) : 'relevance',
  };
}

/** Aucun critère exploitable ? */
export function isEmptyFilters(f: AiFilters): boolean {
  return (
    f.contentType === 'all' &&
    f.includeGenres.length === 0 &&
    f.excludeGenres.length === 0 &&
    !f.actorName &&
    !f.yearMin &&
    !f.yearMax &&
    !f.minRating &&
    !f.maxDurationMinutes &&
    !f.language &&
    f.epgKeywords.length === 0 &&
    f.titleKeywords.length === 0 &&
    f.themes.length === 0 &&
    f.searchTerms.length === 0 &&
    f.tmdbKeywordQueries.length === 0 &&
    f.suggestedTitles.length === 0 &&
    f.plotKeywords.length === 0
  );
}

const TYPE_LABELS: Record<AiContentType, string> = {
  all: 'Tout',
  movie: 'Films',
  series: 'Séries',
  live: 'TV en direct',
};

export const contentTypeLabel = (t: AiContentType) => TYPE_LABELS[t];

const TYPE_SHORT_LABELS: Record<AiContentType, string> = {
  all: 'Tout',
  movie: 'Film',
  series: 'Série',
  live: 'Direct',
};

/** Libellé court des puces et du message « aucun résultat » (Film / Série / Direct). */
export const contentTypeShortLabel = (t: AiContentType) => TYPE_SHORT_LABELS[t];

/** « Film · Histoire · Religion · avec Tom Hanks · 1990–1999 » (message « aucun résultat »). */
export function criteriaSummary(f: AiFilters): string {
  const parts: string[] = [];
  if (f.contentType !== 'all') parts.push(TYPE_SHORT_LABELS[f.contentType]);
  parts.push(...f.includeGenres.map((g) => AI_GENRE_LABELS[g]));
  parts.push(...f.themes.filter((t) => !parts.some((p) => p.toLowerCase() === t.toLowerCase())));
  if (f.actorName) parts.push(`avec ${f.actorName}`);
  if (f.yearMin && f.yearMax) parts.push(f.yearMin === f.yearMax ? `${f.yearMin}` : `${f.yearMin}–${f.yearMax}`);
  else if (f.yearMin) parts.push(`depuis ${f.yearMin}`);
  else if (f.yearMax) parts.push(`jusqu'à ${f.yearMax}`);
  if (f.minRating) parts.push(`note ≥ ${f.minRating}/10`);
  if (f.maxDurationMinutes) parts.push(`< ${formatMinutes(f.maxDurationMinutes)}`);
  if (f.language) parts.push(LANGUAGE_LABELS[f.language]);
  parts.push(...f.excludeGenres.map((g) => `sans ${AI_GENRE_LABELS[g].toLowerCase()}`));
  parts.push(...f.titleKeywords.map((k) => `« ${k} »`));
  return parts.join(' · ') || 'vos critères';
}

export function formatMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h > 0 ? `${h} h${m ? ` ${String(m).padStart(2, '0')}` : ''}` : `${m} min`;
}

/** Résumé lisible (repli quand l'IA ne fournit pas d'explication). */
export function describeFilters(f: AiFilters): string {
  const parts: string[] = [];
  parts.push(f.contentType === 'all' ? 'Films, séries et chaînes' : TYPE_LABELS[f.contentType]);
  if (f.includeGenres.length) parts.push(f.includeGenres.map((g) => AI_GENRE_LABELS[g].toLowerCase()).join(' / '));
  if (f.excludeGenres.length) parts.push(`sans ${f.excludeGenres.map((g) => AI_GENRE_LABELS[g].toLowerCase()).join(' ni ')}`);
  if (f.themes.length) parts.push(`thème : ${f.themes.join(', ').toLowerCase()}`);
  if (f.actorName) parts.push(`avec ${f.actorName}`);
  if (f.yearMin && f.yearMax) parts.push(f.yearMin === f.yearMax ? `de ${f.yearMin}` : `de ${f.yearMin} à ${f.yearMax}`);
  else if (f.yearMin) parts.push(`depuis ${f.yearMin}`);
  else if (f.yearMax) parts.push(`jusqu'à ${f.yearMax}`);
  if (f.minRating) parts.push(`note ≥ ${f.minRating}/10`);
  if (f.maxDurationMinutes) parts.push(`moins de ${formatMinutes(f.maxDurationMinutes)}`);
  if (f.language) parts.push(`en ${LANGUAGE_NAMES[f.language]}`);
  if (f.epgKeywords.length) parts.push(`programme : ${f.epgKeywords.join(', ')}`);
  if (f.titleKeywords.length) parts.push(`titre : ${f.titleKeywords.join(', ')}`);
  return parts.join(' · ');
}
