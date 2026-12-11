/**
 * Recherche IA en langage naturel (Google AI Studio / Gemini).
 *
 * - Clé : personnalisée (SecureStore) > `EXPO_PUBLIC_AI_API_KEY` (.env / EAS).
 *   Aucune clé : analyse hors-ligne uniquement.
 * - Endpoint officiel `v1beta/models/{model}:generateContent`, SANS paramètre
 *   `?key=` (les clés `AQ.…` reçoivent un 401 si la clé est dans l'URL) : la clé
 *   part uniquement dans l'en-tête `x-goog-api-key`, pour tous les formats
 *   (`AQ.…` comme `AIza…`). La clé est nettoyée (espaces, guillemets).
 * - Modèles découverts dynamiquement (`resolveAvailableGeminiModels`) : liste
 *   `GET v1beta/models` (cache 12 h par clé), modèles `generateContent` de la
 *   famille `flash` classés du plus récent au plus ancien ; liste statique
 *   `gemini-flash-latest`, `gemini-2.5-flash` si le listing échoue. Aucun nom
 *   de modèle n'est imposé : un modèle retiré disparaît du listing. Modèle retiré (HTTP 404),
 *   surcharge (503 « high demand »), quota (429), délai ou erreur réseau :
 *   bascule silencieuse sur le modèle suivant ; le
 *   parseur local hors-ligne n'intervient qu'une fois toute la liste épuisée
 *   (ou clé refusée). Un modèle surchargé passe en fin de liste 2 min, un
 *   modèle introuvable (404) 10 min.
 */
import { createTimeoutSignal, NetworkError, toNetworkError } from '../http';
import { AI_GENRE_LABELS, AI_GENRES, isEmptyFilters, sanitizeAiFilters, type AiFilters } from './aiFilters';
import { completeThemes } from './aiThemes';
import { parseNaturalQuery } from './localNlpParser';
import { aiKeyStore } from '@/storage/secureStore';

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

/** URL generateContent exacte, jamais de `?key=` (clé dans l'en-tête `x-goog-api-key`). */
const generateUrl = (model: string) => `${API_BASE}/${model}:generateContent`;

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
/**
 * Ordre de la cascade : `gemini-3.8-flash` (fiable, ~9-10 s) d'abord ; `gemini-flash-latest`
 * en dernier recours (souvent en HTTP 503). Sert aussi de repli si le listing des modèles
 * échoue (réseau, droits de la clé).
 */
export const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-flash-latest'];
export const FALLBACK_GEMINI_MODELS = GEMINI_MODELS;
/** Ordre préféré quand ces modèles sont proposés par l'API ; les autres `gemini-*-flash` suivent. */
const PREFERRED_GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-3.5-flash', 'gemini-flash-latest'];
/** Nombre maximal de modèles essayés par requête (temps de réponse borné). */
const MAX_CASCADE = 4;
const MODELS_CACHE_MS = 12 * 3_600_000;
/** Listing en échec : la liste statique est gardée 5 min avant un nouvel essai. */
const MODELS_FAILURE_CACHE_MS = 5 * 60_000;
const LIST_TIMEOUT_MS = 8_000;
/** Délai par tentative (par modèle) : `gemini-3.8-flash` répond en ~9-10 s, marge incluse. */
const TIMEOUT_MS = 18_000;
/** Modèle introuvable / retiré (404) : mis de côté longtemps. */
const MODEL_MISSING_MS = 10 * 60_000;
/** Surcharge passagère (503, 429, 5xx, délai, réseau) : mis de côté brièvement. */
const MODEL_BUSY_MS = 2 * 60_000;

/** Modèles en échec récent : fin de la mise à l'écart. */
const failedModels = new Map<string, number>();

// --- Découverte des modèles -------------------------------------------------------------

interface GeminiModelInfo {
  name?: string;
  supportedGenerationMethods?: string[];
}

const modelsCache = new Map<string, { models: string[]; expires: number }>();

/** `gemini-2.5-flash-lite-preview-06-17` → [2, 5] ; `gemini-flash-latest` → [] */
const versionOf = (id: string) => (/^gemini-(\d+)(?:\.(\d+))?/.exec(id) ?? []).slice(1).map((n) => Number(n ?? 0));

/** Classement : préférés d'abord, puis version décroissante, stable avant preview, complet avant lite. */
export function rankGeminiModels(ids: string[]): string[] {
  const flash = [...new Set(ids)].filter(
    (id) => /^gemini-/.test(id) && /flash/.test(id) && !/(image|tts|audio|live|embedding|thinking|8b)/.test(id),
  );
  const preferred = PREFERRED_GEMINI_MODELS.filter((id) => flash.includes(id));
  const others = flash
    .filter((id) => !preferred.includes(id))
    .sort((a, b) => {
      const [va, vb] = [versionOf(a), versionOf(b)];
      for (let i = 0; i < 2; i++) if ((vb[i] ?? -1) !== (va[i] ?? -1)) return (vb[i] ?? -1) - (va[i] ?? -1);
      const rank = (id: string) => (/(preview|exp)/.test(id) ? 2 : 0) + (/lite/.test(id) ? 1 : 0);
      return rank(a) - rank(b) || a.localeCompare(b);
    });
  return [...preferred, ...others];
}

/**
 * Modèles `generateContent` réellement disponibles pour cette clé, du préféré
 * au dernier recours (cache mémoire 12 h par clé). Ne rejette jamais : liste
 * statique `FALLBACK_GEMINI_MODELS` si le listing échoue.
 */
export async function resolveAvailableGeminiModels(apiKey: string): Promise<string[]> {
  const key = cleanApiKey(apiKey);
  const cached = modelsCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.models;
  const timeout = createTimeoutSignal(LIST_TIMEOUT_MS);
  try {
    const ids: string[] = [];
    let pageToken = '';
    for (let page = 0; page < 5; page++) {
      const url = `${API_BASE}?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
      const response = await fetch(url, { signal: timeout.signal, headers: { 'x-goog-api-key': key } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as { models?: GeminiModelInfo[]; nextPageToken?: string };
      for (const m of data.models ?? []) {
        if (m.name && m.supportedGenerationMethods?.includes('generateContent')) ids.push(m.name.replace(/^models\//, ''));
      }
      pageToken = data.nextPageToken ?? '';
      if (!pageToken) break;
    }
    const ranked = rankGeminiModels(ids);
    if (ranked.length === 0) throw new Error('aucun modèle flash');
    modelsCache.set(key, { models: ranked, expires: Date.now() + MODELS_CACHE_MS });
    return ranked;
  } catch {
    modelsCache.set(key, { models: FALLBACK_GEMINI_MODELS, expires: Date.now() + MODELS_FAILURE_CACHE_MS });
    return FALLBACK_GEMINI_MODELS;
  } finally {
    timeout.cleanup();
  }
}

/** Modèles à essayer dans l'ordre de la cascade, ceux en échec récent en dernier (jamais retirés). */
async function modelOrder(apiKey: string): Promise<string[]> {
  const models = (await resolveAvailableGeminiModels(apiKey)).slice(0, MAX_CASCADE);
  const now = Date.now();
  const healthy = models.filter((m) => (failedModels.get(m) ?? 0) <= now);
  return [...healthy, ...models.filter((m) => !healthy.includes(m))];
}

/** Erreur passagère propre au modèle ou au réseau : on bascule sur le modèle suivant. */
function isTransient(error: unknown): boolean {
  if (!(error instanceof NetworkError)) return true;
  if (error.code === 'auth') return false;
  const status = error.status;
  return status === undefined || status === 429 || status === 408 || status >= 500;
}

function noteFailure(model: string, error: unknown) {
  if (!(error instanceof NetworkError)) return;
  if (error.status === 404) failedModels.set(model, Date.now() + MODEL_MISSING_MS);
  else if (error.code !== 'auth' && error.code !== 'parse' && isTransient(error)) failedModels.set(model, Date.now() + MODEL_BUSY_MS);
}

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

// --- Appel Gemini ----------------------------------------------------------------------

const GENRE_GLOSSARY = AI_GENRES.map((g) => `${g} (${AI_GENRE_LABELS[g]})`).join(', ');

const SYSTEM_PROMPT = `Tu es le moteur de recherche de l'application IPTV ICNTV (films, séries, chaînes TV en direct avec guide EPG).
Traduis la demande de l'utilisateur (souvent en français, parfois dictée à la voix) en filtres JSON stricts. Ces filtres servent à un matching STRICT dans le catalogue de l'utilisateur : n'invente aucun critère absent de la demande.
Règles :
- contentType : "movie" (film), "series" (série), "live" (chaîne TV, direct, match, info, JT, en ce moment) ou "all" si rien n'est précisé.
- includeGenres / excludeGenres : identifiants de genres TMDB normalisés, uniquement parmi : ${GENRE_GLOSSARY}. « historique » = history ; « qui fait peur » = horror. Les négations (« sans », « pas de », « évite ») vont dans excludeGenres. Si la demande porte sur un thème narratif (religion, histoire, guerre…) sans parler de musique, ajoute "music" dans excludeGenres pour écarter concerts et clips.
- themes : sujets explicites de la demande, en français, majuscule initiale, 0 à 3 éléments (ex. « un film historique qui parle de religion » → ["Religion", "Histoire"] ; « un film sur l'espace » → ["Espace"]). [] si la demande ne cite aucun sujet.
- searchTerms : si themes est non vide, 8 à 12 mots-clés et synonymes en minuscules, en français ET en anglais, susceptibles d'apparaître dans un titre, un nom de catégorie ou un synopsis (ex. religion → "religion", "religieux", "foi", "dieu", "église", "prêtre", "moine", "pape", "bible", "coran", "islam", "chrétien", "juif", "prophète", "spirituel", "monastère", "croisade", "faith", "church", "god", "priest"). Sinon [].
- tmdbKeywordQueries : si themes est non vide, 1 à 3 mots-clés TMDB courts en anglais (ex. ["religion", "faith", "christianity"] ou ["islam"]). Sinon [].
- actorName : nom complet d'un acteur ou réalisateur cité, sinon null. Corrige l'orthographe si elle est évidente.
- yearMin / yearMax : années (ex. « récent » = ${new Date().getFullYear() - 3} au minimum ; « années 90 » = 1990–1999 ; « ancien / classique » = yearMax 1999), sinon null.
- minRating : note minimale sur 10 (« bien noté » = 7, « excellent / chef-d'œuvre » = 7.5), sinon null.
- maxDurationMinutes : durée maximale (« court » = 100, « moins de 2 h » = 120), sinon null.
- language : langue audio demandée, code ISO parmi "ar", "fr", "en", "es", "tr", "ko", "ja", "hi" (« en arabe », « film égyptien » = "ar" ; « série turque » = "tr" ; « film français » / « en VF » = "fr" ; « en anglais » / « américain » = "en" ; « coréen » = "ko" ; « japonais » = "ja" ; « indien » / « Bollywood » = "hi" ; « espagnol » = "es"), sinon null.
- epgKeywords : mots précis à chercher dans le programme en cours des chaînes (ex. "Ligue 1", "rugby", "journal"), sinon [].
- titleKeywords : mots d'un titre précis cité par l'utilisateur, sinon [].
- explanation : une phrase courte en français décrivant ce que tu as compris.
Format de sortie OBLIGATOIRE : un unique objet JSON valide conforme au schéma fourni, avec TOUS les champs (tableaux vides [] et null quand un critère est absent). Aucun texte avant ou après, aucun bloc markdown, aucun commentaire.`;

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    contentType: { type: 'STRING', enum: ['all', 'movie', 'series', 'live'] },
    includeGenres: { type: 'ARRAY', items: { type: 'STRING', enum: [...AI_GENRES] } },
    excludeGenres: { type: 'ARRAY', items: { type: 'STRING', enum: [...AI_GENRES] } },
    themes: { type: 'ARRAY', items: { type: 'STRING' } },
    searchTerms: { type: 'ARRAY', items: { type: 'STRING' } },
    tmdbKeywordQueries: { type: 'ARRAY', items: { type: 'STRING' } },
    actorName: { type: 'STRING', nullable: true },
    yearMin: { type: 'INTEGER', nullable: true },
    yearMax: { type: 'INTEGER', nullable: true },
    minRating: { type: 'NUMBER', nullable: true },
    maxDurationMinutes: { type: 'INTEGER', nullable: true },
    language: { type: 'STRING', nullable: true, enum: ['ar', 'fr', 'en', 'es', 'tr', 'ko', 'ja', 'hi'] },
    epgKeywords: { type: 'ARRAY', items: { type: 'STRING' } },
    titleKeywords: { type: 'ARRAY', items: { type: 'STRING' } },
    explanation: { type: 'STRING' },
  },
  required: [
    'contentType',
    'includeGenres',
    'excludeGenres',
    'themes',
    'searchTerms',
    'tmdbKeywordQueries',
    'epgKeywords',
    'titleKeywords',
    'explanation',
  ],
  propertyOrdering: [
    'contentType',
    'includeGenres',
    'excludeGenres',
    'themes',
    'searchTerms',
    'tmdbKeywordQueries',
    'actorName',
    'yearMin',
    'yearMax',
    'minRating',
    'maxDurationMinutes',
    'language',
    'epgKeywords',
    'titleKeywords',
    'explanation',
  ],
} as const;

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  error?: { message?: string; status?: string };
}

/** POST generateContent ; renvoie le texte de la première réponse. */
async function generate(model: string, rawKey: string, body: unknown, signal?: AbortSignal): Promise<string> {
  const apiKey = cleanApiKey(rawKey);
  const timeout = createTimeoutSignal(TIMEOUT_MS, signal);
  try {
    const response = await fetch(generateUrl(model), {
      method: 'POST',
      signal: timeout.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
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
    if (data.promptFeedback?.blockReason) throw new NetworkError('parse', `Demande bloquée par l'IA (${data.promptFeedback.blockReason}).`);
    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    if (!text.trim()) throw new NetworkError('parse', "Réponse vide de l'IA.");
    return text;
  } catch (error) {
    throw toNetworkError(error, timeout.didTimeout(), !!signal?.aborted);
  } finally {
    timeout.cleanup();
  }
}

function parseJson(text: string): unknown {
  const cleaned = text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '');
  try {
    return JSON.parse(cleaned);
  } catch {
    const object = /\{[\s\S]*\}/.exec(cleaned);
    if (object) return JSON.parse(object[0]);
    throw new NetworkError('parse', "Réponse IA illisible (JSON attendu).");
  }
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
 * Traduit une phrase en filtres : Gemini (avec repli de modèle), sinon parseur
 * local. Ne rejette jamais (sauf annulation).
 */
export async function interpretQuery(query: string, signal?: AbortSignal): Promise<AiInterpretation> {
  const text = query.trim();
  const { key } = await resolveKey();
  if (!key) return { filters: parseNaturalQuery(text), source: 'local', warning: 'aucune clé IA configurée' };
  const body = {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{ role: 'user', parts: [{ text }] }],
    generationConfig: {
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
    },
  };

  let lastError = 'IA injoignable.';
  for (const model of await modelOrder(key)) {
    try {
      const raw = sanitizeAiFilters(parseJson(await generate(model, key, body, signal)));
      // Thème oublié par l'IA mais reconnu par le dictionnaire local (religion, espace…) : on le garde.
      const filters = completeThemes(raw.themes.length ? raw : { ...raw, themes: parseNaturalQuery(text).themes });
      if (isEmptyFilters(filters)) {
        // Rien d'exploitable : le parseur local tente sa chance.
        const local = parseNaturalQuery(text);
        if (!isEmptyFilters(local)) return { filters: local, source: 'local', warning: "L'IA n'a extrait aucun critère." };
      }
      return { filters, source: 'gemini', model };
    } catch (error) {
      if (signal?.aborted) throw error;
      noteFailure(model, error);
      lastError = `${model} : ${error instanceof Error ? error.message : String(error)}`;
      // Clé refusée : inutile d'essayer l'autre modèle.
      if (error instanceof NetworkError && error.code === 'auth') break;
    }
  }
  return { filters: parseNaturalQuery(text), source: 'local', warning: lastError };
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
 * Test minimal (« Réponds OK ») d'une clé (ou de la clé active) : vraie requête
 * generateContent, statut exact renvoyé (« Succès 200 » ou détail HTTP).
 */
export async function testAiKey(candidate?: string): Promise<AiKeyTestResult> {
  const key = cleanApiKey(candidate) || (await resolveKey()).key;
  if (!key) return { ok: false, message: 'Aucune clé détectée (secret vide au build et aucune clé saisie sur l’appareil).' };
  const body = {
    contents: [{ role: 'user', parts: [{ text: 'Réponds OK' }] }],
    generationConfig: { temperature: 0, maxOutputTokens: 64 },
  };
  let last: AiKeyTestResult = { ok: false, message: 'Gemini injoignable.' };
  for (const model of await modelOrder(key)) {
    const started = Date.now();
    const success = (): AiKeyTestResult => {
      failedModels.delete(model);
      const latencyMs = Date.now() - started;
      return { ok: true, status: 200, model, latencyMs, message: `Succès 200 · ${model} · ${latencyMs} ms` };
    };
    try {
      await generate(model, key, body);
      return success();
    } catch (error) {
      // Réponse 200 mais texte vide (jetons consommés par le raisonnement) : la clé fonctionne.
      if (error instanceof NetworkError && error.code === 'parse') return success();
      noteFailure(model, error);
      const status = error instanceof NetworkError ? error.status : undefined;
      const detail = error instanceof Error ? error.message : String(error);
      last = { ok: false, status, model, message: `${status ? `HTTP ${status}` : 'Sans réponse'} · ${model} · ${detail}` };
      // Clé refusée : inutile d'essayer un autre modèle.
      if (error instanceof NetworkError && error.code === 'auth') break;
    }
  }
  return last;
}
