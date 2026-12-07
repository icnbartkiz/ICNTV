/**
 * Thèmes courants reconnus hors-ligne : détection dans la phrase, mots-clés
 * FR + EN pour le matching catalogue / synopsis, et requêtes de mots-clés TMDB.
 * Gemini produit ses propres thèmes ; ceux qui portent le même nom sont
 * complétés par ce dictionnaire.
 */
import type { AiFilters, AiGenre } from './aiFilters';

export interface AiThemeDef {
  id: string;
  /** Libellé affiché (« Thème : Religion »). */
  label: string;
  /** Détection dans le texte `plain` (minuscules, sans accents, entouré d'espaces). */
  detect: RegExp;
  /** Genre équivalent : un titre de ce genre satisfait aussi le thème. */
  genre?: AiGenre;
  searchTerms: string[];
  tmdbKeywordQueries: string[];
}

export const AI_THEMES: AiThemeDef[] = [
  {
    id: 'religion',
    label: 'Religion',
    detect: / (religions?|religieu(?:x|se|ses)|foi|croyances?|croyants?|dieu|dieux|divin(?:e|s|es)?|spirituel(?:le|s|les)?|spiritualite|eglises?|pretres?|moines?|religieuses?|nonnes?|papes?|bibles?|bibliques?|coran|islam|musulmans?|chretien(?:ne|s|nes)?|christianisme|jesus|christ|juifs?|juives?|judaisme|bouddhis(?:me|tes?)|prophetes?|monasteres?|croisades?|saints?|miracles?)\b/,
    searchTerms: [
      'religion', 'religieux', 'religieuse', 'foi', 'dieu', 'église', 'prêtre', 'moine', 'nonne', 'pape', 'bible',
      'biblique', 'coran', 'islam', 'chrétien', 'juif', 'prophète', 'spirituel', 'monastère', 'croisade', 'jésus',
      'christ', 'messie', 'apôtre', 'saint', 'miracle', 'faith', 'church', 'god', 'priest', 'monk', 'nun', 'pope',
      'jesus', 'religious', 'prophet', 'crusade',
    ],
    tmdbKeywordQueries: ['religion', 'faith', 'christianity'],
  },
  {
    id: 'space',
    label: 'Espace',
    detect: / (espace|spatial(?:e|es|aux)?|astronomie|astronautes?|cosmonautes?|planetes?|galaxies?|etoiles|cosmos|nasa|fusees?|mars|lune|extraterrestres?|aliens?|vaisseaux? spatia(?:l|ux))\b/,
    genre: 'scifi',
    searchTerms: [
      'espace', 'spatial', 'astronaute', 'cosmonaute', 'planète', 'galaxie', 'étoile', 'cosmos', 'nasa', 'fusée',
      'mars', 'lune', 'orbite', 'extraterrestre', 'alien', 'vaisseau', 'apollo', 'space', 'astronaut', 'planet',
      'galaxy', 'moon', 'rocket',
    ],
    tmdbKeywordQueries: ['space', 'astronaut', 'outer space'],
  },
  {
    id: 'war',
    label: 'Guerre',
    detect: / (guerres?|guerriers?|militaires?|soldats?|armees?|batailles?|combats?|front|tranchees?|resistance|nazis?|debarquement|vietnam|ww2|ww1|seconde guerre|premiere guerre)\b/,
    genre: 'war',
    searchTerms: [
      'guerre', 'militaire', 'soldat', 'armée', 'bataille', 'combat', 'front', 'tranchée', 'résistance', 'nazi',
      'débarquement', 'vietnam', 'commando', 'régiment', 'war', 'soldier', 'army', 'battle', 'military', 'wwii',
    ],
    tmdbKeywordQueries: ['war', 'world war ii', 'soldier'],
  },
  {
    id: 'sport',
    label: 'Sport',
    detect: / (sports?|sportifs?|sportives?|foot|football|soccer|footballeurs?|rugby|tennis|basket|basketball|boxe|boxeurs?|cyclisme|athletisme|jeux olympiques|olympiques?|courses?|equipe|entraineurs?|champions?|championnat)\b/,
    genre: 'sport',
    searchTerms: [
      'sport', 'football', 'foot', 'footballeur', 'rugby', 'tennis', 'basket', 'boxe', 'boxeur', 'cyclisme',
      'athlétisme', 'olympique', 'champion', 'championnat', 'entraîneur', 'équipe', 'match', 'stade', 'soccer',
      'boxing', 'coach', 'team',
    ],
    tmdbKeywordQueries: ['sport', 'football', 'boxing'],
  },
  {
    id: 'history',
    label: 'Histoire',
    detect: / (historiques?|history|historical|histoire vraie|histoire de france|grande histoire|l histoire(?! d )|epoque|moyen age|medieva(?:l|le|ux|les)|antiquite|antiques?|rois?|reines?|empires?|empereurs?|revolution|napoleon|romains?|pharaons?|chevaliers?|biopics?|faits? reels?|histoire vraie)\b/,
    genre: 'history',
    searchTerms: [
      'histoire', 'historique', 'époque', 'moyen âge', 'médiéval', 'antiquité', 'roi', 'reine', 'empire', 'empereur',
      'révolution', 'napoléon', 'romain', 'pharaon', 'chevalier', 'dynastie', 'biopic', 'history', 'historical',
      'king', 'queen', 'medieval',
    ],
    tmdbKeywordQueries: ['history', 'historical figure', 'biography'],
  },
  {
    id: 'family',
    label: 'Famille',
    detect: / (familles?|familial(?:e|es)?|familiaux|enfants?|gamins?|parents?|freres?|soeurs?|peres?|meres?|tous publics?)\b/,
    genre: 'family',
    searchTerms: [
      'famille', 'familial', 'enfant', 'enfants', 'parent', 'père', 'mère', 'frère', 'sœur', 'fils', 'fille',
      'grand-mère', 'grand-père', 'family', 'kids', 'children', 'father', 'mother',
    ],
    tmdbKeywordQueries: ['family', 'family relationships', 'children'],
  },
  {
    id: 'crime',
    label: 'Enquête',
    detect: / (polici(?:er|ere)s?|enquetes?|enqueteurs?|detectives?|inspecteurs?|commissaires?|flics?|police|crimes?|criminels?|meurtres?|assassinats?|tueurs?|serial killer|polars?|mafia|gangsters?)\b/,
    genre: 'crime',
    searchTerms: [
      'enquête', 'enquêteur', 'détective', 'inspecteur', 'commissaire', 'police', 'policier', 'flic', 'crime',
      'criminel', 'meurtre', 'assassinat', 'tueur', 'mafia', 'gangster', 'polar', 'detective', 'murder', 'killer',
      'investigation', 'cop',
    ],
    tmdbKeywordQueries: ['investigation', 'detective', 'murder'],
  },
  {
    id: 'romance',
    label: 'Amour',
    detect: / (amour|amoureu(?:x|se|ses)|romance|romantiques?|couples?|mariages?|love|passion|coup de foudre|histoire d amour)\b/,
    genre: 'romance',
    searchTerms: [
      'amour', 'amoureux', 'amoureuse', 'romance', 'romantique', 'couple', 'mariage', 'passion', 'cœur', 'baiser',
      'fiancé', 'love', 'romantic', 'wedding', 'kiss',
    ],
    tmdbKeywordQueries: ['love', 'romance', 'falling in love'],
  },
  {
    id: 'magic',
    label: 'Magie',
    detect: / (magie|magiques?|magiciens?|magiciennes?|sorciers?|sorcieres?|sorcellerie|fantastiques?|fantasy|dragons?|fees?|elfes?|enchante(?:e|s|es)?|sortileges?|baguette)\b/,
    genre: 'fantasy',
    searchTerms: [
      'magie', 'magique', 'magicien', 'sorcier', 'sorcière', 'sorcellerie', 'dragon', 'fée', 'elfe', 'enchanté',
      'sortilège', 'royaume', 'légende', 'magic', 'wizard', 'witch', 'sorcery', 'fairy',
    ],
    tmdbKeywordQueries: ['magic', 'wizard', 'witch'],
  },
];

/** Minuscules, sans accents, ponctuation → espaces (même forme que `searchText`). */
export function normalizeTerm(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Thème du dictionnaire correspondant à un libellé (« Religion », « religieux », « Histoire »…). */
export function findTheme(label: string): AiThemeDef | undefined {
  const plain = normalizeTerm(label);
  if (!plain) return undefined;
  return (
    AI_THEMES.find((t) => normalizeTerm(t.label) === plain || t.id === plain) ??
    AI_THEMES.find((t) => t.detect.test(` ${plain} `))
  );
}

/** Thèmes du dictionnaire détectés dans une phrase (texte `plain`). */
export const themesIn = (text: string): AiThemeDef[] => AI_THEMES.filter((t) => t.detect.test(text));

const unique = (values: string[]) => {
  const seen = new Set<string>();
  return values.filter((v) => {
    const k = normalizeTerm(v);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

/** 1 requête par thème d'abord, puis les suivantes (max 3). */
function interleave(lists: string[][], max: number): string[] {
  const out: string[] = [];
  for (let i = 0; out.length < max && lists.some((l) => i < l.length); i++) {
    for (const l of lists) if (i < l.length) out.push(l[i]);
  }
  return unique(out).slice(0, max);
}

const MAX_SEARCH_TERMS = 40;

/**
 * Complète les filtres (IA ou locaux) avec le dictionnaire : mots-clés et
 * requêtes TMDB des thèmes connus, et exclusion implicite des concerts / clips
 * quand un thème narratif est demandé sans rapport avec la musique.
 */
export function completeThemes(f: AiFilters): AiFilters {
  const defs = f.themes.map(findTheme).filter((d): d is AiThemeDef => !!d);
  const searchTerms = unique([...f.searchTerms, ...defs.flatMap((d) => d.searchTerms)]).slice(0, MAX_SEARCH_TERMS);
  // Un thème déjà couvert par un genre demandé (Histoire ↔ history) passe par `with_genres` :
  // ses mots-clés TMDB dilueraient ceux du thème propre (Religion).
  const uncovered = defs.filter((d) => !d.genre || !f.includeGenres.includes(d.genre));
  const tmdbKeywordQueries = f.tmdbKeywordQueries.length
    ? f.tmdbKeywordQueries
    : interleave((uncovered.length ? uncovered : defs).map((d) => d.tmdbKeywordQueries), 3);
  const musicAsked =
    f.includeGenres.includes('music') || f.themes.some((t) => /musi|concert|chant|danse|rap/.test(normalizeTerm(t)));
  // Thème « propre » (non couvert par un genre demandé, ex. Religion) : concerts et clips hors-sujet.
  const narrative = f.themes.some((t) => {
    const g = findTheme(t)?.genre;
    return !g || !f.includeGenres.includes(g);
  });
  const excludeGenres =
    narrative && !musicAsked && f.contentType !== 'live' && !f.excludeGenres.includes('music')
      ? [...f.excludeGenres, 'music' as const]
      : f.excludeGenres;
  return { ...f, searchTerms, tmdbKeywordQueries, excludeGenres };
}

/** Retire un thème (puce) avec ses mots-clés propres ; sans thème restant, plus aucun mot-clé thématique. */
export function removeTheme(f: AiFilters, label: string): Partial<AiFilters> {
  const themes = f.themes.filter((t) => t !== label);
  if (themes.length === 0) return { themes, searchTerms: [], tmdbKeywordQueries: [] };
  const removed = findTheme(label);
  if (!removed) return { themes };
  const kept = themes.map(findTheme).filter((d): d is AiThemeDef => !!d);
  const keptTerms = new Set(kept.flatMap((d) => d.searchTerms).map(normalizeTerm));
  const keptQueries = new Set(kept.flatMap((d) => d.tmdbKeywordQueries));
  const removedTerms = new Set(removed.searchTerms.map(normalizeTerm));
  return {
    themes,
    searchTerms: f.searchTerms.filter((t) => keptTerms.has(normalizeTerm(t)) || !removedTerms.has(normalizeTerm(t))),
    tmdbKeywordQueries: f.tmdbKeywordQueries.filter((q) => keptQueries.has(q) || !removed.tmdbKeywordQueries.includes(q)),
  };
}

/** Thème du dictionnaire lié à un libellé : son genre équivalent, s'il existe. */
export const themeGenre = (label: string): AiGenre | undefined => findTheme(label)?.genre;

/** Mots-clés propres à un thème connu (sinon `undefined` : on utilise ceux de l'IA). */
export const themeTerms = (label: string): string[] | undefined => findTheme(label)?.searchTerms;
