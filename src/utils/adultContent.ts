/**
 * Détection heuristique des catégories pour adultes, à partir de leur nom.
 * Sert uniquement à PROPOSER un verrouillage par défaut : l'utilisateur garde la main.
 */
const ADULT_PATTERNS: RegExp[] = [
  /\bx{3,}\b/, // xxx
  /\badult[eo]?s?\b/, // adult, adulte(s), adulto(s)
  /\bfor adults?\b/,
  /\bporn[oa]?\b/,
  /\bsex[eoy]?\b/, // sex, sexe, sexo, sexy
  /\berotic[ao]?s?\b|\berotique\b|\berotik\b/,
  /(^|[^\d])18\s*\+|\+\s*18($|[^\d])|\(18\)|\[18\]/, // 18+, +18, (18)
  /\bnsfw\b/,
  /\bx-?rated\b/,
  /\bhentai\b/,
  /\b(playboy|hustler|brazzers|dorcel|redlight|penthouse|vivid|private spice)\b/,
];

/** Minuscules + suppression des accents ("Érotique" → "erotique"). */
function normalize(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

export function isAdultCategoryName(name: string): boolean {
  const normalized = normalize(name);
  return ADULT_PATTERNS.some((pattern) => pattern.test(normalized));
}
