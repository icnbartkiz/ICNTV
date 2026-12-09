/**
 * Passage de relais du déverrouillage parental vers l'écran ouvert DEPUIS une
 * catégorie déverrouillée (fiche film / série, lecteur), uniquement en mémoire.
 *
 * Quand un écran perd le focus avec une catégorie temporairement déverrouillée,
 * il « offre » ce déverrouillage pendant quelques secondes. Seul un écran qui
 * s'ouvre à ce moment pour la MÊME catégorie peut le prendre (une seule fois) :
 * la fiche ou le lecteur s'ouvre sans redemander le code. Si personne ne le
 * prend (changement d'onglet, Réglages…), l'écran d'origine se reverrouille à
 * son retour.
 */

const OFFER_TTL_MS = 4000;

let offer: { key: string; at: number } | null = null;
/** Catégories dont le relais a été pris (l'écran d'origine reste déverrouillé à son retour). */
const taken = new Set<string>();

export function offerHandoff(key: string) {
  offer = { key, at: Date.now() };
  taken.delete(key);
}

function takeNow(key: string): boolean {
  if (!offer || offer.key !== key || Date.now() - offer.at > OFFER_TTL_MS) return false;
  offer = null;
  taken.add(key);
  return true;
}

/**
 * Prend le relais pour `key` s'il est offert (attend brièvement que l'écran
 * d'origine signale la perte de focus, qui suit l'ouverture du nouvel écran).
 */
export async function takeHandoff(key: string, waitMs = 400): Promise<boolean> {
  if (takeNow(key)) return true;
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (takeNow(key)) return true;
  }
  return false;
}

/** L'écran d'origine revient : son déverrouillage a-t-il été transmis à un écran enfant ? */
export function consumeTakenFlag(key: string): boolean {
  const was = taken.delete(key);
  if (offer?.key === key) offer = null;
  return was;
}

/**
 * Écran démonté (retour arrière vers la liste des catégories) : son offre est
 * retirée, rouvrir la catégorie redemande le code PIN. Le relais déjà pris par
 * un écran parent encore ouvert (`taken`) n'est pas touché.
 */
export function withdrawHandoff(key: string) {
  if (offer?.key === key) offer = null;
}
