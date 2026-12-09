/**
 * Recherche IA en langage naturel (Google AI Studio / Gemini).
 *
 * - Clé : personnalisée (SecureStore) > `EXPO_PUBLIC_AI_API_KEY` (.env / EAS).
 *   Aucune clé : analyse hors-ligne uniquement.
 * - Endpoint officiel `v1beta/models/{model}:generateContent`, SANS paramètre
 *   `?key=` (les clés `AQ.…` reçoivent un 401 si la clé est dans l'URL) : la clé
 *   part uniquement dans l'en-tête `x-goog-api-key`, pour tous les formats
 *   (`AQ.…` comme `AIza…`). La clé est nettoyée (espaces, guillemets).
 * - Modèles : `gemini-flash-latest`, repli `gemini-2.5-flash` puis
 *   `gemini-3.5-flash-lite` (recommandé par l'API quand 2.5 est retiré), puis
 *   parseur local hors-ligne (réseau, quota, clé refusée, réponse illisible).
 *   Un modèle en échec (404, délai, 5xx) est ignoré 10 min pour rester rapide.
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
export const AI_MODELS = ['gemini-flash-latest', 'gemini-2.5-flash', 'gemini-3.5-flash-lite'] as const;
const TIMEOUT_MS = 15_000;
const MODEL_RETRY_MS = 10 * 60_000;

/** Modèles en échec récent (introuvable, délai dépassé, erreur serveur) : date de l'échec. */
const failedModels = new Map<string, number>();

/** Modèles à essayer, ceux en échec récent en dernier. */
function modelOrder(): string[] {
  const now = Date.now();
  const healthy = AI_MODELS.filter((m) => now - (failedModels.get(m) ?? 0) > MODEL_RETRY_MS);
  return [...healthy, ...AI_MODELS.filter((m) => !healthy.includes(m))];
}

function noteFailure(model: string, error: unknown) {
  if (!(error instanceof NetworkError)) return;
  if (error.code === 'timeout' || error.status === 404 || (error.status !== undefined && error.status >= 500)) {
    failedModels.set(model, Date.now());
  }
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
      if (response.status === 429) throw new NetworkError('http', 'Quota IA atteint (HTTP 429).', 429);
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
  for (const model of modelOrder()) {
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
  for (const model of modelOrder()) {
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
