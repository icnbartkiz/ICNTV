import { Modal, StyleSheet, Text, View } from 'react-native';

import { Focusable } from '@/components/Focusable';
import { toggleFavoriteWithToast, toggleWatchLaterWithToast } from '@/components/media/UserListButtons';
import { createStore, useStore } from '@/store/createStore';
import { listItemKey, useIsFavorite, useIsWatchLater, type ListEntryInput } from '@/store/userListsStore';
import { colors } from '@/theme';

interface QuickMenuState {
  entry: ListEntryInput | null;
  title: string;
}

const quickMenuStore = createStore<QuickMenuState>({ entry: null, title: '' });
const selectMenu = (s: QuickMenuState) => s;

/**
 * Menu rapide d'une carte Film / Série (appui long au doigt, ou appui long
 * sur OK à la télécommande) : ❤️ Favoris / 🔖 À regarder plus tard sans ouvrir la fiche.
 */
export function openQuickListMenu(entry: ListEntryInput, title = entry.item.name) {
  quickMenuStore.setState({ entry, title });
}

const closeQuickListMenu = () => quickMenuStore.setState({ entry: null });

/** À monter une fois (layout principal). */
export function QuickListMenuHost() {
  const { entry, title } = useStore(quickMenuStore, selectMenu);
  return (
    <Modal visible={!!entry} transparent animationType="fade" onRequestClose={closeQuickListMenu} statusBarTranslucent supportedOrientations={['landscape', 'portrait']}>
      <View style={styles.backdrop}>
        {entry ? <QuickListMenuCard entry={entry} title={title} /> : null}
      </View>
    </Modal>
  );
}

function QuickListMenuCard({ entry, title }: { entry: ListEntryInput; title: string }) {
  const key = listItemKey(entry.playlistId, entry.item.kind, entry.item.id);
  const favorite = useIsFavorite(key);
  const later = useIsWatchLater(key);
  const media = entry.item.kind === 'vod' || entry.item.kind === 'series';
  return (
    <View style={styles.card}>
      <Text style={styles.title} numberOfLines={2}>
        {title}
      </Text>
      <Focusable
        onPress={() => toggleFavoriteWithToast(entry)}
        hasTVPreferredFocus
        focusScale={1.03}
        accessibilityLabel={favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}
        style={[styles.option, favorite && styles.optionOn]}
      >
        <Text style={styles.optionText}>{favorite ? '❤️ Dans mes favoris  ✕' : '❤️ Ajouter aux favoris'}</Text>
      </Focusable>
      {media ? (
        <Focusable
          onPress={() => toggleWatchLaterWithToast(entry)}
          focusScale={1.03}
          accessibilityLabel={later ? 'Retirer de À regarder plus tard' : 'Ajouter à À regarder plus tard'}
          style={[styles.option, later && styles.optionOn]}
        >
          <Text style={styles.optionText}>{later ? '🔖 À voir plus tard  ✕' : '🔖 À regarder plus tard'}</Text>
        </Focusable>
      ) : null}
      <Focusable onPress={closeQuickListMenu} focusScale={1.03} accessibilityLabel="Fermer" style={styles.option}>
        <Text style={styles.optionText}>✕ Fermer</Text>
      </Focusable>
    </View>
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
    maxWidth: 460,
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
  optionOn: {
    backgroundColor: colors.primary,
  },
  optionText: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '800',
  },
});
