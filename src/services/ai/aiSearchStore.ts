/**
 * État de la recherche IA, indépendant de l'écran et de la barre de recherche
 * standard : le mode (`ai` / `standard`), la phrase, les critères, l'état de
 * l'appel et les résultats survivent aux re-rendus, au clavier virtuel qui se
 * ferme et aux changements d'onglet. Seul `setSearchMode` change le mode.
 */
import { useSyncExternalStore } from 'react';

import type { AiFilters } from './aiFilters';
import type { AiResults } from './applyAiFilters';
import { getAiKeyInfo, interpretQuery, type AiInterpretation } from './aiSearchService';

export type SearchMode = 'standard' | 'ai';

export type AiStatus =
  | { phase: 'idle'; message?: string }
  | { phase: 'analyzing'; via: 'gemini' | 'local'; query: string }
  | {
      phase: 'done';
      source: 'gemini' | 'local';
      model?: string;
      /** Raison du repli sur l'analyse locale. */
      reason?: string;
      durationMs: number;
      /** Réponse servie par le cache mémoire (`aiQueryCache`), sans appel réseau. */
      cached?: boolean;
    };

export interface AiSearchState {
  searchMode: SearchMode;
  /** Texte du champ IA (jamais partagé avec la recherche standard). */
  aiQuery: string;
  /** Dernière phrase réellement analysée. */
  aiSubmittedQuery: string;
  aiCriteria: AiFilters | null;
  aiStatus: AiStatus;
  /** Résultats et critères qui les ont produits. */
  aiResults: { criteria: AiFilters; results: AiResults } | null;
}

let state: AiSearchState = {
  searchMode: 'standard',
  aiQuery: '',
  aiSubmittedQuery: '',
  aiCriteria: null,
  aiStatus: { phase: 'idle' },
  aiResults: null,
};

const listeners = new Set<() => void>();

function setState(patch: Partial<AiSearchState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAiSearchStore(): AiSearchState {
  return useSyncExternalStore(subscribe, () => state);
}

export const getAiSearchState = () => state;

/** Seul moyen de changer de mode (onglet choisi explicitement, ou ouverture depuis l'accueil). */
export function setSearchMode(mode: SearchMode) {
  if (state.searchMode !== mode) setState({ searchMode: mode });
}

export function setAiQuery(aiQuery: string) {
  setState({ aiQuery });
}

/** Modifie les critères (puces) : les résultats sont recalculés par l'écran. */
export function updateAiCriteria(patch: Partial<AiFilters>) {
  if (state.aiCriteria) setState({ aiCriteria: { ...state.aiCriteria, ...patch } });
}

export function setAiResults(criteria: AiFilters, results: AiResults) {
  setState({ aiResults: { criteria, results } });
}

const MIN_QUERY_LENGTH = 3;
let controller: AbortController | null = null;

// --- Cache LRU des requêtes IA -----------------------------------------------------------

/** Nombre de phrases mémorisées (les plus récemment utilisées). */
const AI_QUERY_CACHE_SIZE = 30;

/**
 * `aiQueryCache` : phrase normalisée → interprétation Gemini. Une `Map` garde
 * l'ordre d'insertion : l'entrée relue est replacée en fin, la plus ancienne
 * (en tête) est évincée au-delà de 30. Le MÊME objet `filters` est renvoyé, donc
 * les résultats déjà calculés pour lui s'affichent aussi sans recalcul.
 * Seules les réponses Gemini sont mises en cache : un repli local (erreur
 * réseau, quota…) sera retenté à la prochaine recherche.
 */
const aiQueryCache = new Map<string, AiInterpretation>();

const cacheKey = (query: string) =>
  query
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

function readCache(key: string): AiInterpretation | undefined {
  const hit = aiQueryCache.get(key);
  if (hit) {
    aiQueryCache.delete(key);
    aiQueryCache.set(key, hit);
  }
  return hit;
}

function writeCache(key: string, value: AiInterpretation) {
  aiQueryCache.delete(key);
  aiQueryCache.set(key, value);
  while (aiQueryCache.size > AI_QUERY_CACHE_SIZE) {
    const oldest = aiQueryCache.keys().next().value;
    if (oldest === undefined) break;
    aiQueryCache.delete(oldest);
  }
}

/**
 * Lance l'analyse IA d'une phrase (bouton, validation du clavier, exemple).
 * La clé est relue à chaque appel ; sans clé, ou si Gemini échoue, l'analyse
 * locale prend le relais immédiatement. Le mode reste « ai ».
 */
export async function runAiSearch(rawQuery: string): Promise<void> {
  const query = rawQuery.trim();
  setState({ searchMode: 'ai', aiQuery: rawQuery });
  if (query.length < MIN_QUERY_LENGTH) {
    setState({ aiStatus: { phase: 'idle', message: `Saisissez au moins ${MIN_QUERY_LENGTH} caractères.` } });
    return;
  }
  controller?.abort();
  const current = new AbortController();
  controller = current;

  // Phrase déjà analysée : affichage instantané, sans réseau.
  const key = cacheKey(query);
  const cached = readCache(key);
  if (cached) {
    controller = null;
    setState({
      aiSubmittedQuery: query,
      aiCriteria: cached.filters,
      aiStatus: { phase: 'done', source: cached.source, model: cached.model, durationMs: 0, cached: true },
    });
    return;
  }

  const keyInfo = await getAiKeyInfo().catch(() => ({ source: 'none' as const, masked: '' }));
  if (current.signal.aborted) return;
  const started = Date.now();
  setState({
    aiSubmittedQuery: query,
    aiStatus: { phase: 'analyzing', via: keyInfo.source === 'none' ? 'local' : 'gemini', query },
  });

  try {
    const result = await interpretQuery(query, current.signal);
    if (current.signal.aborted) return;
    if (result.source === 'gemini') writeCache(key, result);
    setState({
      aiCriteria: result.filters,
      aiStatus: {
        phase: 'done',
        source: result.source,
        model: result.model,
        reason: result.warning,
        durationMs: Date.now() - started,
      },
    });
  } catch {
    // Remplacée par une recherche plus récente.
  } finally {
    if (controller === current) controller = null;
  }
}
