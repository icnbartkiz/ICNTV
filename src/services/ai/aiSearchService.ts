/**
 * Recherche IA en langage naturel (Google AI Studio / Gemini).
 *
 * - Clé : personnalisée (SecureStore) > `EXPO_PUBLIC_AI_API_KEY` (.env / EAS).
 *   Aucune clé : analyse hors-ligne uniquement.
 * - Endpoint officiel `v1beta/models/{model}:generateContent`, SANS paramètre
 *   `?key=` (les clés `AQ.…` reçoivent un 401 si la clé est dans l'URL) : la clé
 *   part uniquement dans l'en-tête `x-goog-api-key`. La clé est nettoyée.
 * - Course parallèle (`raceGemini`) : `gemini-3.5-flash-lite` et `gemini-3.8-flash`
 *   sont interrogés EN MÊME TEMPS (`Promise.any`). La première réponse HTTP 200
 *   exploitable gagne et annule aussitôt l'autre requête (AbortController
 *   partagé). Délai global de la course : 12 s. `generationConfig` simple et
 *   accepté par tous les modèles (JSON, 450 jetons max, température 0.2), sans
 *   `thinkingConfig` (`gemini-3.8-flash` rejette `thinkingLevel: MINIMAL` en HTTP 400).
 *   `gemini-2.5-flash` n'est plus utilisé (HTTP 404 pour les nouveaux projets).
 *   `gemini-flash-latest` n'est plus utilisé (alias souvent saturé → délai dépassé).
 * - Prompt minimal : la phrase, les seules catégories du catalogue qui partagent un
 *   mot avec elle (20 au plus, aucune pour une intrigue) et le schéma JSON attendu. Les critères hors schéma (année
 *   maximale, durée, programme EPG, thèmes) viennent du parseur local.
 * - Intrigue décrite sans titre (« combat entre un dinosaure et un gorille ») :
 *   Gemini renvoie `suggestedTitles` (12 titres exacts, FR + VO anglaise) placés
 *   en tête des résultats par `applyAiFilters`, et `plotKeywords` (3 à 6 mots de
 *   l'intrigue) cherchés dans le synopsis local (`normalizedPlot`).
 * - Les deux modèles en échec (ou clé refusée) : parseur local hors-ligne.
 */
import { NetworkError, toNetworkError } from '../http';
import { AI_GENRES, AI_SORT_BY, isEmptyFilters, sanitizeAiFilters, type AiFilters } from './aiFilters';
import { completeThemes } from './aiThemes';
import { parseNaturalQuery } from './localNlpParser';
import { aiKeyStore } from '@/storage/secureStore';
import { significantTerms } from '@/store/catalogStore';

/**
 * Nettoie une clé copiée-collée : espaces et retours à la ligne, puis guillemets
 * accidentels autour de la valeur (`"AQ.…"` dans `.env` ou un secret GitHub).
 */
export function cleanApiKey(raw: string | null | undefined): string {
  let key = (raw ?? '').trim();
  while (key.length >= 2 && /^["'`]/.test(key) && key.endsWith(key[0])) key = key.slice(1, -1).trim();
  return key.replace(/^["'`]+|["'`]+$/g, '').trim();
}

/** Clé par défaut, fournie par l'environnement de build (jamais écrite dans le code). */
export const DEFAULT_AI_API_KEY = cleanApiKey(process.env.EXPO_PUBLIC_AI_API_KEY);

// --- Clé ------------------------------------------------------------------------------

export type AiKeySource = 'custom' | 'default' | 'none';

/**
 * Clé relue à CHAQUE appel (pas de cache) : une clé saisie ou supprimée dans
 * les Paramètres est prise en compte immédiatement. Ordre : SecureStore, puis
 * `EXPO_PUBLIC_AI_API_KEY` (inlinée au build), sinon aucune.
 */
async function resolveKey(): Promise<{ key: string; source: AiKeySource }> {
  const custom = cleanApiKey(await aiKeyStore.get().catch(() => null));
  if (custom) return { key: custom, source: 'custom' };
  return { key: DEFAULT_AI_API_KEY, source: DEFAULT_AI_API_KEY ? 'default' : 'none' };
}

export interface AiKeyInfo {
  source: AiKeySource;
  /** Clé active masquée (« AQ.Ab8...JI0A ») : jamais la clé complète à l'écran. */
  masked: string;
  /** Clé intégrée au build (`EXPO_PUBLIC_AI_API_KEY`) masquée, `''` si le secret était vide. */
  buildMasked: string;
}

/** « AQ.Ab8...JI0A » : début et fin seulement, jamais la clé complète à l'écran. */
export const maskKey = (key: string) => (key.length > 12 ? `${key.slice(0, 6)}...${key.slice(-4)}` : `••••${key.slice(-2)}`);

export async function getAiKeyInfo(): Promise<AiKeyInfo> {
  const { key, source } = await resolveKey();
  return { source, masked: key ? maskKey(key) : '', buildMasked: DEFAULT_AI_API_KEY ? maskKey(DEFAULT_AI_API_KEY) : '' };
}

/** Enregistre une clé personnalisée, ou `null` pour revenir à la clé intégrée. */
export async function setAiApiKey(key: string | null) {
  await aiKeyStore.set(cleanApiKey(key) || null);
}

// --- Appel Gemini (course parallèle) --------------------------------------------------

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

/** URL generateContent exacte, jamais de `?key=` (clé dans l'en-tête `x-goog-api-key`). */
const generateUrl = (model: string) => `${API_BASE}/${model}:generateContent`;

/** Modèles mis en concurrence à chaque requête (le plus rapide gagne). */
export const GEMINI_RACE_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'] as const;
/** Délai GLOBAL de la course (les deux requêtes partagent ce délai). */
export const GEMINI_RACE_TIMEOUT_MS = 12_000;
/** Nombre maximal de noms de catégories envoyés à Gemini (seulement celles liées à la demande). */
const MAX_PROMPT_CATEGORIES = 20;

/** Paramètres universels, identiques pour les deux modèles (aucun `thinkingConfig`). */
const GENERATION_CONFIG = {
  responseMimeType: 'application/json',
  maxOutputTokens: 450,
  temperature: 0.2,
} as const;

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  error?: { message?: string; status?: string };
}

/** POST generateContent ; renvoie le texte (éventuellement vide) de la première réponse HTTP 200. */
async function generate(model: string, apiKey: string, body: object, signal: AbortSignal, didTimeout: () => boolean): Promise<string> {
  try {
    const response = await fetch(generateUrl(model), {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
    });
    const data = (await response.json().catch(() => ({}))) as GeminiResponse;
    if (!response.ok) {
      const detail = data.error?.message ? ` : ${data.error.message}` : '';
      if (response.status === 400 && /api key/i.test(detail)) throw new NetworkError('auth', `Clé IA refusée${detail}`, 400);
      if (response.status === 401 || response.status === 403) throw new NetworkError('auth', `Clé IA refusée (HTTP ${response.status})${detail}`, response.status);
      if (response.status === 429) throw new NetworkError('http', `Quota IA atteint (HTTP 429)${detail}`, 429);
      throw new NetworkError('http', `IA indisponible (HTTP ${response.status})${detail}`, response.status);
    }
    if (data.promptFeedback?.blockReason) throw new NetworkError('parse', `Demande bloquée par l'IA (${data.promptFeedback.blockReason}).`, 200);
    return data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  } catch (error) {
    throw toNetworkError(error, didTimeout(), signal.aborted);
  }
}

export interface GeminiRequest {
  /** Consigne système (optionnelle, courte). */
  system?: string;
  /** Texte envoyé comme message utilisateur (schéma JSON attendu inclus). */
  user: string;
}

export interface GeminiRaceWin<T> {
  model: string;
  value: T;
  /** Temps réel entre le lancement de la course et la réponse gagnante. */
  latencyMs: number;
}

/** Erreur unique, la plus parlante, à partir des échecs de chaque modèle. */
function raceError(errors: unknown[], timedOut: boolean): NetworkError {
  const all = errors.map((e, i) => ({ model: GEMINI_RACE_MODELS[i], error: toNetworkError(e, false, false) }));
  const auth = all.find((e) => e.error.code === 'auth');
  if (auth) return new NetworkError('auth', `${auth.model} : ${auth.error.message}`, auth.error.status);
  if (timedOut) {
    return new NetworkError('timeout', `Aucune réponse de ${GEMINI_RACE_MODELS.join(' ni de ')} en ${GEMINI_RACE_TIMEOUT_MS / 1000} s.`);
  }
  const main = all.find((e) => e.error.status !== undefined) ?? all[0];
  const message = all.map((e) => `${e.model} : ${e.error.message}`).join(' · ');
  return new NetworkError(main?.error.code ?? 'network', message || 'Gemini injoignable.', main?.error.status);
}

/**
 * Course parallèle `gemini-3.5-flash-lite` / `gemini-3.8-flash` (`Promise.any`) : la
 * première réponse HTTP 200 que `parse` accepte gagne, et l'autre requête est
 * annulée immédiatement (AbortController partagé). Délai global : 12 s.
 * Rejette avec une `NetworkError` si les deux échouent (ou si `signal` annule).
 */
export async function raceGemini<T>(
  rawKey: string,
  request: GeminiRequest,
  parse: (text: string) => T,
  signal?: AbortSignal,
): Promise<GeminiRaceWin<T>> {
  const apiKey = cleanApiKey(rawKey);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, GEMINI_RACE_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', onExternalAbort);
  const started = Date.now();

  const body = {
    ...(request.system ? { systemInstruction: { parts: [{ text: request.system }] } } : {}),
    contents: [{ role: 'user', parts: [{ text: request.user }] }],
    generationConfig: GENERATION_CONFIG,
  };

  const run = async (model: string): Promise<GeminiRaceWin<T>> => {
    const text = await generate(model, apiKey, body, controller.signal, () => timedOut);
    const value = parse(text); // Réponse inexploitable : ce modèle perd, l'autre peut encore gagner.
    const latencyMs = Date.now() - started;
    controller.abort(); // Gagnant : la requête concurrente est annulée tout de suite.
    return { model, value, latencyMs };
  };

  try {
    return await Promise.any(GEMINI_RACE_MODELS.map(run));
  } catch (error) {
    if (signal?.aborted) throw new NetworkError('aborted', 'Requête annulée.');
    const errors = (error as { errors?: unknown[] } | null)?.errors ?? [error];
    throw raceError(errors, timedOut);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

// --- Prompt minimal ----------------------------------------------------------------------

/** Nom de catégorie disponible et nombre de titres / chaînes qu'elle contient. */
export interface AiCategoryHint {
  name: string;
  count: number;
}

let categoryHints: AiCategoryHint[] = [];

/** Catégories du catalogue autorisé (fournies par l'écran de recherche) : comptées et dédoublonnées. */
export function setAiCategoryNames(names: Iterable<string>) {
  const counts = new Map<string, number>();
  for (const raw of names) {
    const name = raw.trim();
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  categoryHints = [...counts].map(([name, count]) => ({ name, count }));
}

const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/**
 * Catégories envoyées à Gemini : UNIQUEMENT celles qui partagent un mot avec la
 * demande (20 au plus, les plus fournies d'abord). Une recherche par intrigue
 * (« un homme revit la même journée ») n'envoie donc aucune liste : prompt minimal.
 */
export function pickPromptCategories(query: string, hints: readonly AiCategoryHint[] = categoryHints): string[] {
  // Mots significatifs seulement : « film », « série », « les »… ne rattachent aucune catégorie.
  const words = significantTerms([query]);
  const score = (name: string) => {
    const n = normalize(name);
    return words.reduce((acc, w) => acc + (n.includes(w) ? 1 : 0), 0);
  };
  return hints
    .map((h) => ({ name: h.name, count: h.count, score: score(h.name) }))
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score || b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, MAX_PROMPT_CATEGORIES)
    .map((h) => h.name);
}

const LANGUAGES = ['ar', 'fr', 'en', 'es', 'tr', 'ko', 'ja', 'hi'] as const;

/** Schéma JSON attendu, envoyé dans le prompt (aucun `responseSchema` dans `generationConfig`). */
const SCHEMA_HINT = `{"contentType":"all|movie|series|live","genres":[${AI_GENRES.join('|')}],"excludedGenres":[…],"keywords":[…],"suggestedTitles":[…12 max],"plotKeywords":[…3-6],"actor":string|null,"language":"${LANGUAGES.join('|')}"|null,"minYear":int|null,"minRating":0-10|null,"sortBy":"${AI_SORT_BY.join('|')}"}`;

/**
 * Prompt compact, orienté scènes / intrigues / synopsis (comme Gemini web) :
 * l'IA nomme les œuvres décrites (`suggestedTitles`, FR + VO anglaise) et
 * fournit les mots de l'intrigue (`plotKeywords`) pour le synopsis local.
 */
const SYSTEM_PROMPT = [
  'Tu convertis une demande en JSON de recherche pour un catalogue IPTV (films, séries, direct). JSON seul, conforme au schéma.',
  "Si la demande décrit une intrigue, une scène, un thème ou un personnage sans nommer l'œuvre : identifie les œuvres comme un expert du cinéma.",
  "suggestedTitles : jusqu'à 12 titres exacts, pour CHAQUE œuvre son titre français ET son titre original anglais. Dans ce cas keywords=[] et genres=[].",
  'plotKeywords : 3 à 6 mots essentiels de l\'intrigue, en français et en anglais.',
  "Sinon (genre, acteur, année, chaîne) : suggestedTitles=[], keywords = mots-clés FR+EN. N'invente aucun critère (null ou []). Négations → excludedGenres.",
  'Exemples :',
  '« film les 10 choses à faire avant de mourir » → {"suggestedTitles":["Sans plus attendre","The Bucket List","Ma vie sans moi","My Life Without Me","Avant toi","Me Before You","Nos étoiles contraires","The Fault in Our Stars"],"plotKeywords":["liste","mourir","maladie","bucket list","dying"]}',
  '« un homme se réveille et doit revivre la même journée en boucle » → {"suggestedTitles":["Un jour sans fin","Groundhog Day","Edge of Tomorrow","Palm Springs"],"plotKeywords":["boucle temporelle","même journée","time loop","revivre"]}',
  '« deux prisonniers qui s\'évadent grâce à un poster » → {"suggestedTitles":["Les Évadés","The Shawshank Redemption"],"plotKeywords":["prison","évasion","poster","escape"]}',
].join('\n');

function buildPrompt(query: string): string {
  const categories = pickPromptCategories(query);
  return [
    `Demande : ${query}`,
    categories.length ? `Catégories : ${categories.join(' | ')}` : '',
    `Schéma : ${SCHEMA_HINT}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Analyse hors-ligne : parseur local, plus les mots significatifs de la phrase
 * comme `plotKeywords` (niveau 2 : recherche dans le synopsis local).
 */
function localFilters(text: string): AiFilters {
  const filters = parseNaturalQuery(text);
  return { ...filters, plotKeywords: significantTerms([text]).slice(0, 6) };
}

function parseJson(text: string): unknown {
  if (!text.trim()) throw new NetworkError('parse', "Réponse vide de l'IA.", 200);
  const cleaned = text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '');
  try {
    return JSON.parse(cleaned);
  } catch {
    const object = /\{[\s\S]*\}/.exec(cleaned);
    if (object) return JSON.parse(object[0]);
    throw new NetworkError('parse', 'Réponse IA illisible (JSON attendu).', 200);
  }
}

/** Réponse compacte de Gemini → filtres ; les critères hors schéma viennent du parseur local. */
function toFilters(raw: unknown, query: string): AiFilters {
  if (!raw || typeof raw !== 'object') throw new NetworkError('parse', 'Réponse IA illisible (objet JSON attendu).', 200);
  const o = raw as Record<string, unknown>;
  const local = parseNaturalQuery(query);
  const filters = sanitizeAiFilters({
    contentType: o.contentType,
    includeGenres: o.genres,
    excludeGenres: o.excludedGenres,
    searchTerms: o.keywords,
    suggestedTitles: o.suggestedTitles,
    plotKeywords: o.plotKeywords,
    actorName: o.actor,
    language: o.language,
    yearMin: o.minYear,
    minRating: o.minRating,
    sortBy: o.sortBy,
    yearMax: local.yearMax,
    maxDurationMinutes: local.maxDurationMinutes,
    epgKeywords: local.epgKeywords,
    titleKeywords: local.titleKeywords,
    themes: local.themes,
    tmdbKeywordQueries: local.tmdbKeywordQueries,
  });
  return completeThemes(filters);
}

export interface AiInterpretation {
  filters: AiFilters;
  /** `gemini` : compris par l'IA ; `local` : parseur hors-ligne. */
  source: 'gemini' | 'local';
  model?: string;
  /** Raison du repli sur le parseur local. */
  warning?: string;
}

/**
 * Traduit une phrase en filtres : course Gemini, sinon parseur local.
 * Ne rejette jamais (sauf annulation).
 */
export async function interpretQuery(query: string, signal?: AbortSignal): Promise<AiInterpretation> {
  const text = query.trim();
  const { key } = await resolveKey();
  if (!key) return { filters: localFilters(text), source: 'local', warning: 'aucune clé IA configurée' };
  try {
    const { model, value: filters } = await raceGemini(
      key,
      { system: SYSTEM_PROMPT, user: buildPrompt(text) },
      (raw) => toFilters(parseJson(raw), text),
      signal,
    );
    if (isEmptyFilters(filters)) {
      // Rien d'exploitable : le parseur local tente sa chance.
      const local = localFilters(text);
      if (!isEmptyFilters(local)) return { filters: local, source: 'local', warning: "L'IA n'a extrait aucun critère." };
    }
    return { filters, source: 'gemini', model };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { filters: localFilters(text), source: 'local', warning: error instanceof Error ? error.message : String(error) };
  }
}

export interface AiKeyTestResult {
  ok: boolean;
  message: string;
  model?: string;
  latencyMs?: number;
  /** Code HTTP reçu (200, 400, 401, 403, 429…), absent sans réponse du serveur. */
  status?: number;
}

/**
 * « Tester la connexion Gemini » : même course parallèle que la recherche
 * (`gemini-3.5-flash-lite` / `gemini-3.8-flash`, 12 s) ; affiche le modèle gagnant
 * et son temps de réponse réel, sinon le statut HTTP exact.
 */
export async function testAiKey(candidate?: string): Promise<AiKeyTestResult> {
  const key = cleanApiKey(candidate) || (await resolveKey()).key;
  if (!key) return { ok: false, message: 'Aucune clé détectée (secret vide au build et aucune clé saisie sur l’appareil).' };
  try {
    // Toute réponse HTTP 200 prouve que la clé fonctionne (même un texte vide).
    const { model, latencyMs } = await raceGemini(key, { user: 'Réponds {"ok":true}' }, () => true);
    return { ok: true, status: 200, model, latencyMs, message: `Succès 200 · ${model} gagne la course · ${latencyMs} ms` };
  } catch (error) {
    const status = error instanceof NetworkError ? error.status : undefined;
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, status, message: `${status ? `HTTP ${status}` : 'Sans réponse'} · ${detail}` };
  }
}
