import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { ResultCode, startActivityAsync } from 'expo-intent-launcher';

import IcntvDevice from '../../modules/icntv-device';

/**
 * Dictée vocale intégrée à ICNTV, sans passer par l'assistant global Android TV.
 *
 * `expo-speech-recognition` n'est pas installé : la reconnaissance vocale du système est
 * ouverte par l'intention standard `RecognizerIntent.ACTION_RECOGNIZE_SPEECH` (petite
 * fenêtre « Parlez maintenant » de Google, résultat rendu à ICNTV). Sans reconnaisseur
 * (iOS, box sans services Google) : `unavailable`, l'appelant ouvre alors le clavier
 * (IME) sur le champ de recherche, dont le micro remplit le champ.
 */
export type DictationResult = { kind: 'text'; text: string } | { kind: 'cancelled' } | { kind: 'unavailable' };

const RECOGNIZE_SPEECH = 'android.speech.action.RECOGNIZE_SPEECH';
const EXTRA_RESULTS = 'android.speech.extra.RESULTS';

export async function startDictation(prompt = 'Dites ce que vous voulez regarder…'): Promise<DictationResult> {
  if (Platform.OS !== 'android') return { kind: 'unavailable' };
  try {
    const result = await startActivityAsync(RECOGNIZE_SPEECH, {
      extra: {
        'android.speech.extra.LANGUAGE_MODEL': 'free_form',
        'android.speech.extra.LANGUAGE': 'fr-FR',
        'android.speech.extra.PROMPT': prompt,
        'android.speech.extra.MAX_RESULTS': 1,
      },
    });
    if (result.resultCode !== ResultCode.Success) return { kind: 'cancelled' };
    const raw = (result.extra as Record<string, unknown> | undefined)?.[EXTRA_RESULTS];
    const first = Array.isArray(raw) ? raw[0] : raw;
    const text = typeof first === 'string' ? first.trim() : '';
    return text ? { kind: 'text', text } : { kind: 'cancelled' };
  } catch {
    // ActivityNotFoundException : aucun service de reconnaissance vocale sur l'appareil.
    return { kind: 'unavailable' };
  }
}

/**
 * Touche micro / recherche de la télécommande tant que `enabled` (écran Recherche actif) :
 * consommée par ICNTV (module natif local) au lieu d'ouvrir l'assistant global.
 * Nécessite un build natif contenant `setVoiceKeyCapture` ; sinon sans effet.
 */
export function useVoiceKey(enabled: boolean, onKey: () => void) {
  const onKeyRef = useRef(onKey);
  useEffect(() => {
    onKeyRef.current = onKey;
  });
  useEffect(() => {
    if (!enabled || !IcntvDevice || typeof IcntvDevice.setVoiceKeyCapture !== 'function') return;
    const subscription = IcntvDevice.addListener('onVoiceKey', () => onKeyRef.current());
    IcntvDevice.setVoiceKeyCapture(true);
    return () => {
      IcntvDevice?.setVoiceKeyCapture?.(false);
      subscription.remove();
    };
  }, [enabled]);
}
