/**
 * Traitement par lots asynchrones : boucle interrompue toutes les ~8 ms de
 * travail (`setTimeout(…, 0)`) pour que l'UI (animations, D-Pad) reste fluide
 * pendant l'indexation de catalogues de 100 000+ éléments.
 */
const TIME_SLICE_MS = 8;
const CHECK_EVERY = 256;

export const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** `for…of` découpé en tranches de temps. */
export async function forEachChunked<T>(items: readonly T[], fn: (item: T, index: number) => void): Promise<void> {
  let sliceStart = Date.now();
  for (let i = 0; i < items.length; i++) {
    fn(items[i], i);
    if (i % CHECK_EVERY === CHECK_EVERY - 1 && Date.now() - sliceStart > TIME_SLICE_MS) {
      await yieldToEventLoop();
      sliceStart = Date.now();
    }
  }
}

/** `filter` + `map` en une passe, découpé en tranches de temps (`undefined` = ignoré). */
export async function mapChunked<T, R>(items: readonly T[], fn: (item: T, index: number) => R | undefined): Promise<R[]> {
  const out: R[] = [];
  await forEachChunked(items, (item, i) => {
    const mapped = fn(item, i);
    if (mapped !== undefined) out.push(mapped);
  });
  return out;
}
