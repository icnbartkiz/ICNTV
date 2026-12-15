import { memo, useEffect, useRef, useState, type RefObject } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View, type TextInputInstance } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';

import { Focusable } from '@/components/Focusable';
import { TextField } from '@/components/TextField';
import { VoiceSearchButton } from '@/components/search/VoiceSearchButton';

/** Délai sans frappe avant de transmettre le texte à l'écran (aucun recalcul à chaque touche). */
const DRAFT_COMMIT_MS = 250;

export interface SearchInputBarProps {
  mode: 'standard' | 'ai';
  isTV: boolean;
  /**
   * Texte « officiel » (requête standard, ou `aiQuery` du store). Le champ
   * s'y resynchronise quand il change de l'extérieur (exemple choisi, dictée,
   * retour sur l'onglet), jamais pendant la frappe.
   */
  value: string;
  /** Texte transmis après 250 ms sans frappe (ou aussitôt à la validation). Identité stable attendue. */
  onCommit: (text: string) => void;
  /** Validation (clavier ou bouton « Recherche IA »). Identité stable attendue. */
  onSubmit?: (text: string) => void;
  /** Recherche IA en cours : le bouton affiche un indicateur, les appuis sont ignorés. */
  busy?: boolean;
  inputRef: RefObject<TextInputInstance | null>;
  /** Dictée vocale (identités stables attendues). */
  listening: boolean;
  onVoicePress: () => void;
  onVoiceEndEditing: (text: string) => void;
  onVoiceDisarm?: () => void;
}

/**
 * Barre de recherche (champ + 🎙️ Dictée vocale + ✨ Recherche IA) avec état
 * `draftText` LOCAL : une frappe ne redessine que cette barre, pas les
 * résultats ni les puces de l'écran. Le texte remonte à l'écran après une
 * courte pause, ou immédiatement à la validation.
 */
export const SearchInputBar = memo(function SearchInputBar({
  mode,
  isTV,
  value,
  onCommit,
  onSubmit,
  busy = false,
  inputRef,
  listening,
  onVoicePress,
  onVoiceEndEditing,
  onVoiceDisarm,
}: SearchInputBarProps) {
  const [draftText, setDraftText] = useState(value);
  /** Dernier texte transmis à l'écran : un `value` différent vient de l'extérieur. */
  const committed = useRef(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<string | null>(null);

  // Changement externe (exemple, dictée, effacement) : le brouillon suit.
  useEffect(() => {
    if (value === committed.current) return;
    committed.current = value;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
    setDraftText(value);
  }, [value]);

  const commit = (text: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
    committed.current = text;
    onCommit(text);
  };

  // Texte en attente transmis en quittant l'écran (il survit au changement d'onglet).
  const onCommitRef = useRef(onCommit);
  useEffect(() => {
    onCommitRef.current = onCommit;
  }, [onCommit]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      if (pending.current !== null) onCommitRef.current(pending.current);
    },
    [],
  );

  const onChangeText = (text: string) => {
    setDraftText(text);
    pending.current = text;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => commit(text), DRAFT_COMMIT_MS);
  };

  const submit = (text: string) => {
    commit(text);
    onSubmit?.(text);
  };

  const ai = mode === 'ai';

  return (
    <View style={[styles.row, ai && !isTV && styles.column]}>
      <TextField
        ref={inputRef}
        label=""
        value={draftText}
        onChangeText={onChangeText}
        onSubmitEditing={(e) => {
          if (!ai) return;
          onVoiceDisarm?.();
          submit(e.nativeEvent.text ?? draftText);
        }}
        onEndEditing={(e) => {
          const text = e.nativeEvent.text ?? draftText;
          if (pending.current !== null) commit(text);
          onVoiceEndEditing(text);
        }}
        submitBehavior={ai ? 'blurAndSubmit' : undefined}
        placeholder={ai ? '✨ Décrivez ce que vous voulez regarder…' : '🔍 Chaîne, film ou série…'}
        returnKeyType="search"
        enterKeyHint="search"
        autoCapitalize={ai ? 'sentences' : 'none'}
        autoCorrect={ai}
        autoFocus={!ai && !isTV}
        hasTVPreferredFocus={isTV}
        containerStyle={!ai || isTV ? styles.flex : undefined}
        accessibilityLabel={
          ai
            ? 'Recherche IA en langage naturel. Dictée vocale possible avec le micro du clavier ou de la télécommande.'
            : 'Rechercher dans les chaînes, films et séries'
        }
      />
      <VoiceSearchButton listening={listening} onPress={onVoicePress} />
      {ai ? <LaunchButton isTV={isTV} busy={busy} onPress={() => submit(draftText)} /> : null}
    </View>
  );
});

/**
 * Bouton « Lancer la recherche IA » : dégradé violet, bordure lumineuse fine,
 * coins de 14 px, indicateur de chargement intégré.
 * - Mobile : AUCUNE ombre (`elevation` dessinait un rectangle sous les coins
 *   arrondis sur Android) ; le conteneur arrondi coupe dégradé et ripple.
 * - TV : `Focusable` JAMAIS désactivé (`if (busy) return;`) pour garder le focus,
 *   halo par défaut remplacé par une bordure blanche nette.
 */
function LaunchButton({ isTV, busy, onPress }: { isTV: boolean; busy: boolean; onPress: () => void }) {
  const content = (
    <>
      <LinearGradient
        colors={LAUNCH_GRADIENT}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.launchGradient}
        pointerEvents="none"
      />
      <View style={styles.launchContent}>
        {busy ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Text style={styles.launchIcon}>✨</Text>}
        <Text style={styles.launchText} numberOfLines={1}>
          {busy ? 'Analyse IA en cours...' : 'Recherche IA'}
        </Text>
      </View>
    </>
  );
  if (isTV || Platform.isTV) {
    return (
      <Focusable
        // Jamais `disabled` pendant l'analyse : le focus resterait perdu (saut vers « Accueil »).
        onPress={() => {
          if (busy) return;
          onPress();
        }}
        focusScale={1.04}
        accessibilityLabel="Lancer la recherche IA"
        accessibilityState={{ busy }}
        style={[styles.launchBox, styles.launchTv]}
        focusedStyle={styles.launchTvFocused}
      >
        {content}
      </Focusable>
    );
  }
  return (
    <View style={styles.launchBox}>
      <Pressable
        onPress={() => {
          if (busy) return;
          onPress();
        }}
        accessibilityRole="button"
        accessibilityLabel="Lancer la recherche IA"
        accessibilityState={{ busy }}
        android_ripple={{ color: 'rgba(255,255,255,0.22)', foreground: true }}
        style={({ pressed }) => [styles.launchPressable, pressed && Platform.OS === 'ios' && styles.launchPressed]}
      >
        {content}
      </Pressable>
    </View>
  );
}

const LAUNCH_RADIUS = 14;
const LAUNCH_GRADIENT = ['#6C47FF', '#7C3AED'] as const;
const LAUNCH_BORDER = 'rgba(167, 139, 250, 0.55)';

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  column: {
    flexDirection: 'column',
    alignItems: 'stretch',
  },
  flex: {
    flex: 1,
  },
  /** Conteneur arrondi : coupe dégradé et ripple ; aucune ombre ni elevation. */
  launchBox: {
    minHeight: 50,
    borderRadius: LAUNCH_RADIUS,
    borderWidth: 1,
    borderColor: LAUNCH_BORDER,
    overflow: 'hidden',
    backgroundColor: '#6C47FF',
  },
  launchPressable: {
    minHeight: 48,
    justifyContent: 'center',
  },
  launchPressed: {
    opacity: 0.85,
  },
  launchGradient: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  launchContent: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingHorizontal: 22,
    minHeight: 48,
  },
  launchIcon: {
    fontSize: 18,
    color: '#FFFFFF',
  },
  launchText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: 0.2,
  },
  /** TV : bordure de 2 px constante (pas de saut de mise en page au focus). */
  launchTv: {
    borderWidth: 2,
    justifyContent: 'center',
  },
  launchTvFocused: {
    borderColor: '#FFFFFF',
    shadowOpacity: 0,
    elevation: 0,
  },
});
