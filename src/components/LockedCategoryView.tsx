import { StyleSheet, Text, View } from 'react-native';

import { Focusable } from '@/components/Focusable';
import { colors } from '@/theme';

/**
 * Contenu d'une catégorie verrouillée masqué (reverrouillée après changement
 * de catégorie ou d'écran) : rien n'est affiché tant que le code n'est pas saisi.
 */
export function LockedCategoryView({ name, onUnlock }: { name: string; onUnlock: () => void }) {
  return (
    <View style={styles.root}>
      <Text style={styles.icon}>🔒</Text>
      <Text style={styles.title}>« {name} » est verrouillée</Text>
      <Text style={styles.text}>Le contenu reste masqué tant que le code PIN parental n’a pas été saisi.</Text>
      <Focusable
        onPress={onUnlock}
        hasTVPreferredFocus
        focusScale={1.05}
        accessibilityLabel={`Saisir le code PIN pour ouvrir ${name}`}
        style={styles.button}
      >
        <Text style={styles.buttonText}>🔑 Saisir le code PIN</Text>
      </Focusable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    padding: 24,
  },
  icon: {
    fontSize: 40,
  },
  title: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '800',
    textAlign: 'center',
  },
  text: {
    color: colors.textMuted,
    fontSize: 14,
    textAlign: 'center',
  },
  button: {
    marginTop: 6,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: colors.primary,
  },
  buttonText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '800',
  },
});
