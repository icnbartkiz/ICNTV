import { useEffect, useState } from 'react';

/** Valeur recopiée après `delayMs` sans changement (saisie : pas de calcul à chaque frappe). */
export function useDebouncedValue<T>(value: T, delayMs = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}
