import { StyleSheet, Text, View } from 'react-native';

import { Focusable } from './Focusable';
import { ProfileAvatar } from './ProfileAvatar';
import { ToggleRow } from './ToggleRow';
import { useProfileList } from '@/context/ProfileContext';
import { colors } from '@/theme';
import type { PlaylistSharing } from '@/types/models';

interface SharingPickerProps {
  value: PlaylistSharing;
  onChange: (value: PlaylistSharing) => void;
  /** Créateur de la playlist : toujours autorisé. */
  ownerProfileId: string;
}

/**
 * « Partager cette playlist avec tous les profils » (par défaut), ou choix des
 * profils autorisés en plus du créateur.
 */
export function SharingPicker({ value, onChange, ownerProfileId }: SharingPickerProps) {
  const profiles = useProfileList();
  const others = profiles.filter((p) => p.id !== ownerProfileId);
  const shareAll = value === 'all';
  const selected = new Set(shareAll ? [] : value);

  const toggleProfile = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange([ownerProfileId, ...[...next].filter((p) => p !== ownerProfileId)]);
  };

  return (
    <View style={styles.root}>
      <ToggleRow
        label="Partager cette playlist avec tous les profils"
        description={
          shareAll
            ? 'Visible par tous les profils, y compris ceux créés plus tard.'
            : 'Réservée au profil créateur et aux profils cochés ci-dessous.'
        }
        value={shareAll}
        onChange={(all) => onChange(all ? 'all' : [ownerProfileId])}
      />
      {!shareAll && others.length > 0 ? (
        <View style={styles.profiles}>
          {others.map((p) => {
            const checked = selected.has(p.id);
            return (
              <Focusable
                key={p.id}
                onPress={() => toggleProfile(p.id)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked }}
                accessibilityLabel={`Autoriser le profil ${p.name}`}
                style={[styles.chip, checked && styles.chipOn]}
              >
                <ProfileAvatar avatar={p.avatar} size={28} />
                <Text style={styles.chipText}>
                  {checked ? '✓ ' : ''}
                  {p.name}
                </Text>
              </Focusable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 10,
  },
  profiles: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.surface,
  },
  chipOn: {
    backgroundColor: colors.primary,
  },
  chipText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
});
