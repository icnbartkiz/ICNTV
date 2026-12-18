import { useMemo, useState } from 'react';

/**
 * Fige l'ORDRE d'une liste tant que `frozen` est vrai (focus D-Pad dans la
 * rangée, carrousel en pause…) : les éléments déjà affichés gardent leur place
 * (données rafraîchies sur place), les nouveaux s'ajoutent à la fin, les
 * disparus restent jusqu'au dégel. Aucune carte ne saute sous le focus ; le
 * nouvel ordre s'applique dès que `frozen` repasse à faux.
 */
export function useFrozenOrder<T>(items: T[], frozen: boolean, keyOf: (item: T) => string): T[] {
  const [snapshot, setSnapshot] = useState<T[] | null>(null);
  // Ajustement pendant le rendu (motif React documenté) : pas d'effet, pas de rendu intermédiaire.
  if (frozen && snapshot === null) setSnapshot(items);
  if (!frozen && snapshot !== null) setSnapshot(null);

  return useMemo(() => {
    if (!frozen || !snapshot) return items;
    const byKey = new Map(items.map((i) => [keyOf(i), i]));
    const known = new Set(snapshot.map(keyOf));
    return [...snapshot.map((s) => byKey.get(keyOf(s)) ?? s), ...items.filter((i) => !known.has(keyOf(i)))];
    // keyOf : fonction pure, identité indifférente.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, frozen, snapshot]);
}
