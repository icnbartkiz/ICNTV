import { Alert, StyleSheet, Text, TVFocusGuideView, View } from 'react-native';
import { router } from 'expo-router';

import { Button } from '@/components/Button';
import { Screen, TAB_EDGES } from '@/components/Screen';
import { TmdbKeySection } from '@/components/TmdbKeySection';
import { AiKeySection } from '@/components/settings/AiKeySection';
import { PlaybackSection } from '@/components/settings/PlaybackSection';
import { SyncSection } from '@/components/settings/SyncSection';
import { SubscriptionsCard } from '@/components/playlists/SubscriptionsCard';
import { VpnSection } from '@/components/settings/VpnSection';
import { useActiveProfile, useProfileActions } from '@/context/ProfileContext';
import { useDeviceType } from '@/hooks/useDeviceType';
import { useParentalPin } from '@/hooks/useParentalPin';
import { usePinPrompt } from '@/hooks/usePinPrompt';
import { clearHistory } from '@/storage/libraryRepository';
import { colors } from '@/theme';

export default function SettingsScreen() {
  const profile = useActiveProfile();
  const { signOut } = useProfileActions();
  const { isTV } = useDeviceType();
  const { askPin, pinPrompt } = usePinPrompt();
  const parentalPin = useParentalPin(askPin);

  const defineNew = async () => {
    if (await parentalPin.define()) Alert.alert('Code PIN parental', 'Le code PIN parental a été enregistré.');
  };

  const changePin = async () => {
    if (await parentalPin.change()) Alert.alert('Code PIN parental', 'Le code PIN parental a été modifié.');
  };

  const removePin = async () => {
    if (await parentalPin.remove()) {
      Alert.alert(
        'Code PIN parental supprimé',
        'Les catégories verrouillées demanderont un nouveau code PIN à la prochaine ouverture.',
      );
    }
  };

  return (
    <Screen scroll edges={TAB_EDGES}>
      {/*
        TV : le focus reste dans la colonne des réglages. ▲ en haut, ▼ en bas et ▶ ne
        sortent jamais vers le menu latéral ; seul ◀ depuis la colonne de gauche y retourne.
        `autoFocus` : en revenant du menu, le dernier réglage focalisé reprend le focus.
      */}
      <TVFocusGuideView
        autoFocus={isTV}
        trapFocusUp={isTV}
        trapFocusDown={isTV}
        trapFocusRight={isTV}
        style={styles.content}
      >
        {isTV ? <Text style={styles.title}>Paramètres ICNTV</Text> : null}
        <Text style={styles.section}>Contrôle parental</Text>
        <Text style={styles.help}>
          {profile.hasParentalPin
            ? '🔒 Un code PIN parental protège les catégories verrouillées de ce profil.'
            : "Aucun code PIN parental. Les catégories adultes détectées sont verrouillées par défaut : définissez un code pour pouvoir les ouvrir."}
        </Text>
        <Text style={styles.help}>
          Pour verrouiller une catégorie (TV en direct, Films ou Séries), ouvrez une playlist puis
          faites un appui long sur la catégorie (ou utilisez le bouton 🔓 / 🔒) : vous pouvez la
          protéger par code PIN, retirer son verrouillage ou modifier le code.
        </Text>
        <View style={styles.row}>
          {profile.hasParentalPin ? (
            <>
              <Button
                label="Modifier le code PIN"
                onPress={() => void changePin()}
                hasTVPreferredFocus
              />
              <Button label="Supprimer le code PIN" variant="danger" onPress={() => void removePin()} />
            </>
          ) : (
            <Button
              label="Définir le code PIN parental"
              onPress={() => void defineNew()}
              hasTVPreferredFocus
            />
          )}
        </View>

        <Text style={styles.section}>Profil « {profile.name} »</Text>
        <Text style={styles.help}>
          Historique, reprise de lecture, Ma Liste et chaînes récentes sont propres à ce profil. Les
          playlists accessibles se règlent dans « Modifier le profil » ou dans chaque playlist.
        </Text>
        <View style={styles.row}>
          <Button
            label="Modifier le profil"
            variant="secondary"
            onPress={() => router.push({ pathname: '/profile-editor', params: { id: profile.id } })}
          />
          <Button label="👥 Changer de profil" variant="secondary" onPress={signOut} />
          <Button
            label="Effacer l'historique"
            variant="secondary"
            onPress={() =>
              void clearHistory(profile.id).then(() =>
                Alert.alert('Historique', "L'historique de ce profil a été effacé."),
              )
            }
          />
        </View>

        <SubscriptionsCard />

        <SyncSection />

        <PlaybackSection />

        <VpnSection />

        {/* Options techniques avancées : clé Gemini (titre de section), puis clé TMDB. */}
        <AiKeySection />

        <TmdbKeySection />
      </TVFocusGuideView>

      {pinPrompt}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: 16,
  },
  title: {
    color: colors.text,
    fontSize: 26,
    fontWeight: '900',
  },
  section: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
    marginTop: 8,
  },
  help: {
    color: colors.textMuted,
    fontSize: 15,
    lineHeight: 21,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
});
