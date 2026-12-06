/**
 * État de la recherche IA, indépendant de l'écran et de la barre de recherche
 * standard : le mode (`ai` / `standard`), la phrase, les critères, l'état de
 * l'appel et les résultats survivent aux re-rendus, au clavier virtuel qui se
 * ferme et aux changements d'onglet. Seul `setSearchMode` change le mode.
 */
import { useSyncExternalStore } from 'react';

import type { AiFilters } from './aiFilters';
import type { AiResults } from './applyAiFilters';
import { getAiKeyInfo, interpretQuery } from './aiSearchService';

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

  const key = await getAiKeyInfo().catch(() => ({ source: 'none' as const, masked: '' }));
  if (current.signal.aborted) return;
  const started = Date.now();
  setState({
    aiSubmittedQuery: query,
    aiStatus: { phase: 'analyzing', via: key.source === 'none' ? 'local' : 'gemini', query },
  });

  try {
    const result = await interpretQuery(query, current.signal);
    if (current.signal.aborted) return;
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
