import { Modal, StyleSheet, Text, View } from 'react-native';

import { Focusable } from '@/components/Focusable';
import { createStore, useStore } from '@/store/createStore';
import { colors } from '@/theme';

export interface MenuAction {
  label: string;
  onPress: () => void;
  /** Action destructive (retrait) : mise en évidence. */
  destructive?: boolean;
}

interface ActionMenuState {
  title: string;
  actions: MenuAction[] | null;
}

const menuStore = createStore<ActionMenuState>({ title: '', actions: null });
const selectMenu = (s: ActionMenuState) => s;

/** Délai entre la fermeture de la modale et l'action (le focus natif revient d'abord à l'écran). */
const ACTION_DELAY_MS = 60;

/**
 * Mini-menu d'actions rapides d'une carte (appui long au doigt, ou appui long
 * sur OK à la télécommande) : « Retirer de Reprendre la lecture », « Retirer
 * des favoris », « Ouvrir la fiche »… L'action s'exécute APRÈS la fermeture,
 * pour que le déplacement du focus vers la carte voisine ne soit pas écrasé
 * par la restauration de focus de la modale.
 */
export function openActionMenu(title: string, actions: MenuAction[]) {
  menuStore.setState({ title, actions });
}

const closeMenu = () => menuStore.setState({ actions: null });

/** À monter une fois (layout principal). */
export function ActionMenuHost() {
  const { title, actions } = useStore(menuStore, selectMenu);
  const run = (action: MenuAction) => {
    closeMenu();
    setTimeout(action.onPress, ACTION_DELAY_MS);
  };
  return (
    <Modal
      visible={!!actions}
      transparent
      animationType="fade"
      onRequestClose={closeMenu}
      statusBarTranslucent
      supportedOrientations={['landscape', 'portrait']}
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <Text style={styles.title} numberOfLines={2}>
            {title}
          </Text>
          {actions?.map((action, i) => (
            <Focusable
              key={action.label}
              onPress={() => run(action)}
              hasTVPreferredFocus={i === 0}
              focusScale={1.03}
              accessibilityLabel={action.label}
              style={[styles.option, action.destructive && styles.optionDestructive]}
            >
              <Text style={styles.optionText}>{action.label}</Text>
            </Focusable>
          ))}
          <Focusable onPress={closeMenu} focusScale={1.03} accessibilityLabel="Fermer" style={styles.option}>
            <Text style={styles.optionText}>✕ Fermer</Text>
          </Focusable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 480,
    gap: 10,
    padding: 20,
    borderRadius: 18,
    backgroundColor: colors.surface,
  },
  title: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '900',
    marginBottom: 4,
  },
  option: {
    minHeight: 50,
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderRadius: 12,
    backgroundColor: colors.surfaceAlt,
  },
  optionDestructive: {
    backgroundColor: 'rgba(239,68,68,0.28)',
  },
  optionText: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '800',
  },
});
