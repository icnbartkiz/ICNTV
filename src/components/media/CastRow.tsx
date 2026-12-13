import { memo } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';

import { Focusable } from '@/components/Focusable';
import type { PersonRef } from '@/services/metadata/mediaDetails';
import { colors } from '@/theme';
import { LIST_PERFORMANCE } from '@/utils/listPerformance';

const PHOTO = 96;

interface CastRowProps {
  people: PersonRef[];
  onPress: (person: PersonRef) => void;
}

/** « Casting & Équipe » : liste horizontale de personnes cliquables (D-Pad et tactile). */
export function CastRow({ people, onPress }: CastRowProps) {
  if (people.length === 0) return null;
  return (
    <View style={styles.root}>
      <Text style={styles.section}>Casting & Équipe</Text>
      <FlatList
        horizontal
        {...LIST_PERFORMANCE}
        data={people}
        keyExtractor={(p, i) => `${p.tmdbId ?? p.name}-${p.isDirector ? 'd' : 'a'}-${i}`}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.list}
        // Largeur fixe : photo + 24 (carte), gap 12, marge 4.
        getItemLayout={(_, index) => ({ length: PHOTO + 24 + 12, offset: 4 + (PHOTO + 24 + 12) * index, index })}
        renderItem={({ item }) => <PersonCard person={item} onPress={onPress} />}
      />
    </View>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p.charAt(0).toUpperCase())
    .join('');

const PersonCard = memo(function PersonCard({
  person,
  onPress,
}: {
  person: PersonRef;
  onPress: (person: PersonRef) => void;
}) {
  return (
    <Focusable
      onPress={() => onPress(person)}
      focusScale={1.08}
      accessibilityLabel={`${person.name}${person.role ? `, ${person.role}` : ''}`}
      style={styles.card}
    >
      <View style={styles.photo}>
        {person.photo ? (
          <Image source={person.photo} style={StyleSheet.absoluteFill} contentFit="cover" transition={120} recyclingKey={person.photo} cachePolicy="memory-disk" />
        ) : (
          // Avatar de secours : initiales
          <Text style={styles.initials}>{initials(person.name)}</Text>
        )}
      </View>
      <Text style={styles.name} numberOfLines={2}>
        {person.name}
      </Text>
      {person.role ? (
        <Text style={[styles.role, person.isDirector && styles.director]} numberOfLines={1}>
          {person.role}
        </Text>
      ) : null}
    </Focusable>
  );
});

const styles = StyleSheet.create({
  root: {
    gap: 10,
  },
  section: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
  },
  list: {
    gap: 12,
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
  card: {
    width: PHOTO + 24,
    alignItems: 'center',
    gap: 6,
    padding: 6,
    borderRadius: 12,
  },
  photo: {
    width: PHOTO,
    height: PHOTO,
    borderRadius: PHOTO / 2,
    overflow: 'hidden',
    backgroundColor: colors.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initials: {
    color: colors.textMuted,
    fontSize: 28,
    fontWeight: '800',
  },
  name: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'center',
  },
  role: {
    color: colors.textMuted,
    fontSize: 12,
    textAlign: 'center',
  },
  director: {
    color: colors.focus,
  },
});
