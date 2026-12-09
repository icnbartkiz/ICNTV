import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';

import { KeyboardSafeContainer } from '@/components/ui/KeyboardSafeContainer';
import { useDeviceType } from '@/hooks/useDeviceType';
import { colors } from '@/theme';

interface ScreenProps {
  children: ReactNode;
  /**
   * Contenu défilant (formulaires) : sur mobile, remonte au-dessus du clavier et
   * fait défiler jusqu'au champ actif. Désactiver pour les écrans à FlatList.
   */
  scroll?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
  /** Bords protégés : sans 'bottom' dans les onglets (la barre gère l'encoche). */
  edges?: Edge[];
}

const DEFAULT_EDGES: Edge[] = ['bottom', 'left', 'right'];
/** Écrans affichés dans les onglets (barre de navigation en bas). */
export const TAB_EDGES: Edge[] = ['left', 'right'];

/** Conteneur d'écran : fond, safe area et marges overscan sur TV. */
export function Screen({ children, scroll = false, contentStyle, edges = DEFAULT_EDGES }: ScreenProps) {
  const { isTV } = useDeviceType();
  const padding = isTV ? styles.paddingTV : styles.paddingMobile;

  return (
    <SafeAreaView style={styles.root} edges={edges}>
      {scroll ? (
        <KeyboardSafeContainer contentContainerStyle={[padding, styles.scrollContent, contentStyle]}>
          {children}
        </KeyboardSafeContainer>
      ) : (
        <View style={[styles.root, padding, contentStyle]}>{children}</View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  scrollContent: {
    gap: 16,
  },
  paddingMobile: {
    paddingHorizontal: 16,
    paddingVertical: 16,
  },
  paddingTV: {
    // ~5 % de marge pour l'overscan des téléviseurs
    paddingHorizontal: 64,
    paddingVertical: 32,
  },
});
