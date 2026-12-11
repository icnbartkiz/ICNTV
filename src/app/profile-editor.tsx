import { useEffect, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';

import { Button } from '@/components/Button';
import { Focusable } from '@/components/Focusable';
import { ProfileAvatar } from '@/components/ProfileAvatar';
import { Screen } from '@/components/Screen';
import { TextField } from '@/components/TextField';
import { ToggleRow } from '@/components/ToggleRow';
import { useProfiles } from '@/context/ProfileContext';
import { usePinPrompt } from '@/hooks/usePinPrompt';
import {
  describeSharing,
  isVisibleTo,
  listAllPlaylists,
  setProfileAccess,
} from '@/storage/playlistRepository';
import type { PinChange } from '@/storage/profileRepository';
import { profilePinStore } from '@/storage/secureStore';
import { AVATAR_COLORS, AVATAR_EMOJIS, colors } from '@/theme';
import type { ProfileAvatar as Avatar, Playlist } from '@/types/models';

/** Création (sans `id`) ou édition (avec `id`) d'un profil. */
export default function ProfileEditorScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { profiles, createProfile, updateProfile, deleteProfile } = useProfiles();
  const existing = profiles.find((p) => p.id === id);
  const { askPin, pinPrompt } = usePinPrompt();

  const [name, setName] = useState(existing?.name ?? '');
  const [avatar, setAvatar] = useState<Avatar>(
    existing?.avatar ?? { emoji: AVATAR_EMOJIS[0], color: AVATAR_COLORS[0] },
  );
  const [pinChange, setPinChange] = useState<PinChange>(undefined);
  const [nameError, setNameError] = useState<string>();
  const [saving, setSaving] = useState(false);

  const willHavePin = pinChange === undefined ? !!existing?.hasPin : pinChange !== null;

  // --- Playlists accessibles à ce profil ----------------------------------------
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [access, setAccess] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let active = true;
    void listAllPlaylists().then((list) => {
      if (!active) return;
      setPlaylists(list);
      setAccess(
        Object.fromEntries(
          list.map((p) => [p.id, existing ? isVisibleTo(p, existing.id) : p.sharedWith === 'all']),
        ),
      );
    });
    return () => {
      active = false;
    };
  }, [existing]);

  const toggleAccess = async (playlist: Playlist, allowed: boolean) => {
    // Ouvrir une playlist privée d'un autre profil exige le PIN de ce profil.
    const owner = profiles.find((p) => p.id === playlist.ownerProfileId);
    const wasVisible = existing ? isVisibleTo(playlist, existing.id) : playlist.sharedWith === 'all';
    if (allowed && !wasVisible && owner?.hasPin) {
      const pin = await askPin({
        title: `Playlist de « ${owner.name} »`,
        subtitle: `Code PIN du profil ${owner.name} pour partager « ${playlist.name} »`,
        mode: { type: 'verify', verify: (p) => profilePinStore.verify(owner.id, p) },
      });
      if (pin === null) return;
    }
    setAccess((prev) => ({ ...prev, [playlist.id]: allowed }));
  };

  const applyAccess = async (profileId: string) => {
    for (const p of playlists) {
      if (p.ownerProfileId === profileId) continue;
      const before = existing ? isVisibleTo(p, profileId) : p.sharedWith === 'all';
      if (access[p.id] !== undefined && access[p.id] !== before) {
        await setProfileAccess(p.id, profileId, access[p.id]);
      }
    }
  };

  const definePin = async () => {
    const pin = await askPin({
      title: 'Nouveau code PIN du profil',
      subtitle: '4 chiffres, demandés à chaque ouverture du profil',
      mode: { type: 'create' },
    });
    if (pin) setPinChange(pin);
  };

  const save = async () => {
    if (saving) return;
    if (!name.trim()) {
      setNameError('Le nom est obligatoire.');
      return;
    }
    if (profiles.some((p) => p.id !== id && p.name.toLowerCase() === name.trim().toLowerCase())) {
      setNameError('Un profil porte déjà ce nom.');
      return;
    }
    setSaving(true);
    try {
      if (existing) {
        await updateProfile(existing.id, { name, avatar }, pinChange);
        await applyAccess(existing.id);
      } else {
        const created = await createProfile({ name, avatar }, pinChange);
        await applyAccess(created.id);
      }
      router.back();
    } catch (error) {
      Alert.alert('Erreur', error instanceof Error ? error.message : 'Enregistrement impossible.');
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = () => {
    if (!existing) return;
    Alert.alert(
      `Supprimer « ${existing.name} » ?`,
      'Ses playlists privées, favoris, historique et réglages parentaux seront définitivement effacés. Ses playlists partagées restent accessibles aux autres profils.',
      [
        { text: 'Annuler', style: 'cancel' },
        {
          text: 'Supprimer',
          style: 'destructive',
          onPress: async () => {
            await deleteProfile(existing.id);
            router.back();
          },
        },
      ],
    );
  };

  return (
    <Screen scroll>
      <Stack.Screen options={{ title: existing ? 'Modifier le profil' : 'Nouveau profil' }} />

      <View style={styles.preview}>
        <ProfileAvatar avatar={avatar} size={96} />
      </View>

      <TextField
        label="Nom du profil"
        value={name}
        onChangeText={(t) => {
          setName(t);
          setNameError(undefined);
        }}
        maxLength={20}
        error={nameError}
        hasTVPreferredFocus={!existing}
      />

      <Text style={styles.section}>Avatar</Text>
      <View style={styles.choices}>
        {AVATAR_EMOJIS.map((emoji) => (
          <Focusable
            key={emoji}
            onPress={() => setAvatar((a) => ({ ...a, emoji }))}
            accessibilityLabel={`Avatar ${emoji}`}
            style={[styles.choice, avatar.emoji === emoji && styles.choiceSelected]}
          >
            <Text style={styles.emoji}>{emoji}</Text>
          </Focusable>
        ))}
      </View>

      <Text style={styles.section}>Couleur</Text>
      <View style={styles.choices}>
        {AVATAR_COLORS.map((color) => (
          <Focusable
            key={color}
            onPress={() => setAvatar((a) => ({ ...a, color }))}
            accessibilityLabel={`Couleur ${color}`}
            style={[
              styles.choice,
              { backgroundColor: color },
              avatar.color === color && styles.choiceSelected,
            ]}
          >
            <View />
          </Focusable>
        ))}
      </View>

      <Text style={styles.section}>Verrouillage du profil</Text>
      <Text style={styles.help}>
        {willHavePin
          ? '🔒 Un code PIN est demandé pour ouvrir ce profil.'
          : 'Aucun code PIN : tout le monde peut ouvrir ce profil.'}
      </Text>
      <View style={styles.row}>
        <Button
          label={willHavePin ? 'Changer le code PIN' : 'Définir un code PIN'}
          variant="secondary"
          onPress={() => void definePin()}
        />
        {willHavePin ? (
          <Button label="Retirer le code PIN" variant="ghost" onPress={() => setPinChange(null)} />
        ) : null}
      </View>

      {playlists.length > 0 ? (
        <>
          <Text style={styles.section}>Playlists accessibles</Text>
          <Text style={styles.help}>
            Favoris, historique et reprise de lecture restent propres à chaque profil, même sur une
            playlist partagée.
          </Text>
          {playlists.map((p) => {
            const owner = profiles.find((o) => o.id === p.ownerProfileId);
            const isOwner = !!existing && p.ownerProfileId === existing.id;
            return (
              <ToggleRow
                key={p.id}
                label={p.name}
                description={
                  isOwner
                    ? 'Ajoutée par ce profil (toujours accessible)'
                    : `${describeSharing(p)}${owner ? ` · ajoutée par ${owner.name}${owner.hasPin ? ' 🔒' : ''}` : ''}`
                }
                value={isOwner || !!access[p.id]}
                disabled={isOwner}
                onChange={(v) => void toggleAccess(p, v)}
              />
            );
          })}
        </>
      ) : null}

      <Button
        label={existing ? 'Enregistrer' : 'Créer le profil'}
        onPress={() => void save()}
        loading={saving}
        style={styles.save}
      />
      {existing ? (
        <Button label="Supprimer le profil" variant="danger" onPress={confirmDelete} />
      ) : null}

      {pinPrompt}
    </Screen>
  );
}

const styles = StyleSheet.create({
  preview: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  section: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
    marginTop: 8,
  },
  help: {
    color: colors.textMuted,
    fontSize: 14,
  },
  choices: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  choice: {
    width: 52,
    height: 52,
    borderRadius: 12,
    backgroundColor: colors.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  choiceSelected: {
    borderColor: colors.text,
  },
  emoji: {
    fontSize: 26,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  save: {
    marginTop: 16,
  },
});
