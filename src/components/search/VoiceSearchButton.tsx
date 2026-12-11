import { useRef, useState, type RefObject } from 'react';
import { ActivityIndicator, StyleSheet, Text, View, type StyleProp, type TextInputInstance, type ViewStyle } from 'react-native';

import { Focusable } from '@/components/Focusable';
import { runAiSearch } from '@/services/ai/aiSearchStore';
import { startDictation } from '@/services/voiceSearch';
import { colors } from '@/theme';

/** Longueur minimale d'une phrase dictée pour lancer la Recherche IA. */
const MIN_DICTATION_LENGTH = 3;

/**
 * Dictée vocale de l'écran Recherche :
 * 1. vide le champ ;
 * 2. ouvre la reconnaissance vocale intégrée (Android) : la phrase reconnue remplit le
 *    champ et lance aussitôt la Recherche IA ;
 * 3. sans reconnaissance vocale sur l'appareil : focus sur le champ (clavier / IME ouvert,
 *    son micro remplit le champ) et Recherche IA lancée à la fin de la saisie.
 */
export function useVoiceDictation({
  inputRef,
  clear,
}: {
  inputRef: RefObject<TextInputInstance | null>;
  clear: () => void;
}) {
  const [listening, setListening] = useState(false);
  /** Repli clavier : la prochaine fin de saisie lance la Recherche IA. */
  const armed = useRef(false);

  const start = async () => {
    if (listening) return;
    clear();
    setListening(true);
    try {
      const result = await startDictation();
      if (result.kind === 'text') {
        void runAiSearch(result.text);
      } else if (result.kind === 'unavailable') {
        armed.current = true;
        inputRef.current?.focus();
      }
    } finally {
      setListening(false);
    }
  };

  return {
    listening,
    start: () => void start(),
    /** Soumission déjà gérée par l'appelant : pas de second lancement à la fin de saisie. */
    disarm: () => {
      armed.current = false;
    },
    /** À brancher sur `onEndEditing` du champ (repli clavier). */
    onEndEditing: (text: string) => {
      if (!armed.current) return;
      armed.current = false;
      if (text.trim().length >= MIN_DICTATION_LENGTH) void runAiSearch(text);
    },
  };
}

/** Bouton « 🎙️ Dictée vocale » : jamais désactivé (focus TV conservé), appuis ignorés pendant l'écoute. */
export function VoiceSearchButton({
  listening,
  onPress,
  style,
}: {
  listening: boolean;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Focusable
      onPress={() => {
        if (listening) return;
        onPress();
      }}
      focusScale={1.04}
      accessibilityLabel="Dictée vocale : dites ce que vous voulez regarder"
      accessibilityState={{ busy: listening }}
      style={[styles.button, style]}
    >
      <View style={styles.content}>
        {listening ? <ActivityIndicator size="small" color={colors.text} /> : null}
        <Text style={styles.label} numberOfLines={1}>
          {listening ? 'Écoute…' : '🎙️ Dictée vocale'}
        </Text>
      </View>
    </Focusable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 50,
    paddingHorizontal: 18,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: colors.surfaceAlt,
    borderColor: 'rgba(167,139,250,0.6)',
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  label: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '800',
  },
});
