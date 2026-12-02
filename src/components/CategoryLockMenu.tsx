import { useState } from 'react';
import { Alert, Modal, StyleSheet, Text, View } from 'react-native';

import { Button } from './Button';
import type { useParentalControl } from '@/hooks/useParentalControl';
import { colors } from '@/theme';
import type { Category } from '@/types/models';

type Parental = ReturnType<typeof useParentalControl>;

interface MenuOptions {
  /** Ajoute une entrée « Ouvrir » (listes où l'appui simple fait autre chose). */
  onOpen?: (category: Category) => void;
}

/**
 * Menu d'options d'une catégorie (appui long ou bouton 🔒) :
 * protéger par code PIN, retirer le verrou, définir / modifier le code PIN.
 *   const { openMenu, menu } = useCategoryLockMenu(parental);
 * Rendre `menu` une fois dans l'écran, à côté de `pinPrompt`.
 */
export function useCategoryLockMenu(parental: Parental, options: MenuOptions = {}) {
  const [category, setCategory] = useState<Category | null>(null);

  const close = () => setCategory(null);

  /** Ferme le menu avant d'ouvrir le pavé PIN (une seule modale à la fois). */
  const run = (action: (c: Category) => Promise<boolean | void>, done?: string) => () => {
    const target = category;
    close();
    if (!target) return;
    void action(target).then((ok) => {
      if (ok && done) Alert.alert(target.name, done);
    });
  };

  const state = category ? parental.lockState(category) : null;

  const menu = (
    <Modal visible={category !== null} transparent animationType="fade" onRequestClose={close}>
      {category && state ? (
        <View style={styles.overlay}>
          <View style={styles.panel}>
            <Text style={styles.title} numberOfLines={2}>
              {state.locked ? '🔒 ' : ''}
              {category.name}
            </Text>
            <Text style={styles.status}>
              {state.locked
                ? state.autoDetected
                  ? 'Verrouillée automatiquement (contenu adulte détecté).'
                  : 'Protégée par le code PIN parental.'
                : 'Accessible sans code PIN.'}
              {parental.hasParentalPin ? '' : '\nAucun code PIN parental n’est encore défini pour ce profil.'}
            </Text>

            <View style={styles.actions}>
              {options.onOpen ? (
                <Button
                  label="▶ Ouvrir la catégorie"
                  variant="secondary"
                  onPress={() => {
                    close();
                    options.onOpen?.(category);
                  }}
                />
              ) : null}
              {state.locked ? (
                <Button
                  label="🔓 Supprimer le verrouillage PIN"
                  onPress={run(parental.unlock, 'Verrouillage supprimé : la catégorie est accessible sans code.')}
                  hasTVPreferredFocus
                />
              ) : (
                <Button
                  label={parental.hasParentalPin ? '🔒 Verrouiller avec le code PIN' : '🔒 Créer un code PIN et verrouiller'}
                  onPress={run(parental.lock, 'Catégorie verrouillée : le code PIN sera demandé à l’ouverture.')}
                  hasTVPreferredFocus
                />
              )}
              <Button
                label={parental.hasParentalPin ? '🔑 Modifier le code PIN parental' : '🔑 Définir le code PIN parental'}
                variant="secondary"
                onPress={run(parental.changePin, 'Le code PIN parental a été enregistré.')}
              />
              <Button label="Annuler" variant="ghost" onPress={close} />
            </View>
          </View>
        </View>
      ) : null}
    </Modal>
  );

  return { openMenu: setCategory, menu };
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  panel: {
    width: '100%',
    maxWidth: 460,
    backgroundColor: colors.surface,
    borderRadius: 18,
    padding: 22,
    gap: 12,
  },
  title: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
  },
  status: {
    color: colors.textMuted,
    fontSize: 14,
    lineHeight: 20,
  },
  actions: {
    gap: 10,
    marginTop: 4,
  },
});
