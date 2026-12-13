import { useActiveProfile, useProfileActions } from '@/context/ProfileContext';
import type { usePinPrompt } from './usePinPrompt';
import { parentalPinStore } from '@/storage/secureStore';

type AskPin = ReturnType<typeof usePinPrompt>['askPin'];

/**
 * Opérations sur le code PIN parental du profil actif (définir, vérifier,
 * modifier, supprimer). Partagé par les Paramètres et le menu des catégories.
 */
export function useParentalPin(askPin: AskPin) {
  const profile = useActiveProfile();
  const { setParentalPin } = useProfileActions();

  const verify = async (subtitle: string, title = 'Code PIN parental'): Promise<boolean> =>
    (await askPin({
      title,
      subtitle,
      mode: { type: 'verify', verify: (pin) => parentalPinStore.verify(profile.id, pin) },
    })) !== null;

  /** Saisie + confirmation d'un nouveau code. `false` si annulé. */
  const define = async (subtitle = '4 chiffres, demandés pour ouvrir les catégories verrouillées') => {
    const pin = await askPin({ title: 'Nouveau code PIN parental', subtitle, mode: { type: 'create' } });
    if (!pin) return false;
    await setParentalPin(profile.id, pin);
    return true;
  };

  /** Garantit qu'un code existe (le crée au besoin). */
  const ensure = async (subtitle: string) => profile.hasParentalPin || define(subtitle);

  /** Modifier : code actuel exigé, puis nouveau code. */
  const change = async () => {
    if (!profile.hasParentalPin) return define();
    if (!(await verify('Saisissez le code actuel pour le modifier', 'Code PIN parental actuel'))) return false;
    return define();
  };

  /** Supprimer : code actuel exigé. */
  const remove = async () => {
    if (!profile.hasParentalPin) return true;
    if (!(await verify('Saisissez le code actuel pour le supprimer', 'Code PIN parental actuel'))) return false;
    await setParentalPin(profile.id, null);
    return true;
  };

  return { hasPin: profile.hasParentalPin, verify, define, ensure, change, remove };
}
