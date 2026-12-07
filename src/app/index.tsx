import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { Focusable } from '@/components/Focusable';
import { ProfileAvatar } from '@/components/ProfileAvatar';
import { useProfiles } from '@/context/ProfileContext';
import { useDeviceType } from '@/hooks/useDeviceType';
import { usePinPrompt } from '@/hooks/usePinPrompt';
import { profilePinStore } from '@/storage/secureStore';
import { colors } from '@/theme';
import type { Profile } from '@/types/models';

/** Écran « Qui regarde ? » affiché au démarrage. */
export default function WhoIsWatchingScreen() {
  const { ready, profiles, lastProfileId, activeProfile, selectProfile, signOut } = useProfiles();
  const { isTV } = useDeviceType();
  const { askPin, pinPrompt } = usePinPrompt();
  const [managing, setManaging] = useState(false);
  const pendingHome = useRef(false);

  // Revenir sur cet écran (bouton Retour) quitte le profil courant.
  // (callback stable : ne se déclenche qu'aux changements de focus de l'écran)
  useFocusEffect(useCallback(() => signOut(), [signOut]));

  const avatarSize = isTV ? 140 : 96;
  const preferredId =
    profiles.find((p) => p.id === lastProfileId)?.id ?? profiles[0]?.id ?? null;

  const unlock = async (profile: Profile, reason: string): Promise<boolean> => {
    if (!profile.hasPin) return true;
    const pin = await askPin({
      title: `Profil « ${profile.name} »`,
      subtitle: reason,
      mode: { type: 'verify', verify: (p) => profilePinStore.verify(profile.id, p) },
    });
    return pin !== null;
  };

  const onProfilePress = async (profile: Profile) => {
    if (managing) {
      if (await unlock(profile, 'Saisissez le code PIN pour modifier ce profil')) {
        router.push({ pathname: '/profile-editor', params: { id: profile.id } });
      }
      return;
    }
    if (await unlock(profile, 'Saisissez le code PIN du profil')) {
      // La navigation se fait dans l'effet ci-dessous, une fois la garde
      // Stack.Protected levée (le profil actif doit d'abord être appliqué).
      pendingHome.current = true;
      selectProfile(profile.id);
    }
  };

  useEffect(() => {
    if (pendingHome.current && activeProfile) {
      pendingHome.current = false;
      router.push('/home');
    }
  }, [activeProfile]);

  if (!ready) {
    return (
      <View style={[styles.root, styles.center]}>
        <ActivityIndicator size="large" color={colors.text} />
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.root}>
      <ScrollView contentContainerStyle={[styles.content, isTV && styles.contentTV]}>
        <View style={styles.brandBlock}>
          <Text style={[styles.brand, isTV && styles.brandTV]}>ICNTV</Text>
          <Text style={[styles.title, isTV && styles.titleTV]}>
            {managing ? 'Gérer les profils' : 'Qui regarde ?'}
          </Text>
        </View>

        <View style={styles.grid}>
          {profiles.map((profile) => (
            <Focusable
              key={profile.id}
              onPress={() => void onProfilePress(profile)}
              hasTVPreferredFocus={profile.id === preferredId}
              accessibilityLabel={`${managing ? 'Modifier' : 'Choisir'} le profil ${profile.name}${profile.hasPin ? ', verrouillé' : ''}`}
              focusScale={1.1}
              style={styles.tile}
            >
              <View>
                <ProfileAvatar avatar={profile.avatar} size={avatarSize} />
                {managing ? <Text style={styles.badge}>✏️</Text> : null}
                {!managing && profile.hasPin ? <Text style={styles.badge}>🔒</Text> : null}
              </View>
              <Text style={[styles.name, isTV && styles.nameTV]} numberOfLines={1}>
                {profile.name}
              </Text>
            </Focusable>
          ))}

          <Focusable
            onPress={() => router.push('/profile-editor')}
            hasTVPreferredFocus={profiles.length === 0}
            accessibilityLabel="Ajouter un profil"
            focusScale={1.1}
            style={styles.tile}
          >
            <View
              style={[
                styles.addAvatar,
                { width: avatarSize, height: avatarSize, borderRadius: avatarSize * 0.22 },
              ]}
            >
              <Text style={{ fontSize: avatarSize * 0.45, color: colors.textMuted }}>＋</Text>
            </View>
            <Text style={[styles.name, isTV && styles.nameTV]}>Ajouter</Text>
          </Focusable>
        </View>

        {profiles.length > 0 ? (
          <Button
            label={managing ? 'Terminé' : 'Gérer les profils'}
            variant="secondary"
            onPress={() => setManaging((m) => !m)}
            style={styles.manage}
          />
        ) : (
          <Text style={styles.hint}>Créez un premier profil pour commencer.</Text>
        )}
        <Button
          label={profiles.length > 0 ? '🔄 Synchronisation & Multi-appareils' : '📲 J’ai déjà ICNTV sur un autre appareil'}
          variant="ghost"
          onPress={() => router.push('/sync')}
          style={styles.manage}
        />
      </ScrollView>
      {pinPrompt}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  center: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 32,
  },
  contentTV: {
    paddingHorizontal: 64,
  },
  brandBlock: {
    alignItems: 'center',
    gap: 6,
  },
  brand: {
    color: '#00D2FF',
    fontSize: 18,
    fontWeight: '900',
    letterSpacing: 6,
  },
  brandTV: {
    fontSize: 26,
  },
  title: {
    color: colors.text,
    fontSize: 30,
    fontWeight: '800',
  },
  titleTV: {
    fontSize: 48,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 24,
  },
  tile: {
    alignItems: 'center',
    gap: 10,
    padding: 8,
    borderRadius: 16,
  },
  badge: {
    position: 'absolute',
    right: -6,
    bottom: -6,
    fontSize: 22,
  },
  name: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '600',
    maxWidth: 140,
  },
  nameTV: {
    fontSize: 22,
    maxWidth: 180,
  },
  addAvatar: {
    borderWidth: 2,
    borderColor: colors.border,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
  },
  manage: {
    minWidth: 220,
  },
  hint: {
    color: colors.textMuted,
    fontSize: 16,
  },
});
