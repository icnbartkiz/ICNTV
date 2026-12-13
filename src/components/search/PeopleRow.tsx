import { FlatList, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';

import { Focusable } from '@/components/Focusable';
import { knownForLabel, tmdbImage, type TmdbPersonHit } from '@/services/metadata/tmdb';
import { colors } from '@/theme';
import { LIST_PERFORMANCE } from '@/utils/listPerformance';

interface PeopleRowProps {
  title: string;
  people: TmdbPersonHit[];
  isTV: boolean;
  onPress: (person: TmdbPersonHit) => void;
}

/** Carrousel « 🎭 Acteurs & Réalisateurs » : portrait rond, nom, œuvres connues. */
export function PeopleRow({ title, people, isTV, onPress }: PeopleRowProps) {
  const size = isTV ? 120 : 88;
  // Cartes de largeur fixe (photo + marges) : `getItemLayout` sans mesure.
  const cardW = size + 28;
  const gap = isTV ? 18 : 12;
  const pad = isTV ? 64 : 16;
  return (
    <View style={styles.root}>
      <Text style={[styles.title, isTV && styles.titleTV]}>{title}</Text>
      <FlatList
        horizontal
        {...LIST_PERFORMANCE}
        data={people}
        keyExtractor={(p) => String(p.id)}
        getItemLayout={(_, index) => ({ length: cardW + gap, offset: pad + (cardW + gap) * index, index })}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[styles.list, isTV && styles.listTV]}
        renderItem={({ item: p }) => {
          const photo = tmdbImage(p.profile_path, 'w185');
          const known = knownForLabel(p);
          return (
            <Focusable
              onPress={() => onPress(p)}
              focusScale={1.08}
              accessibilityLabel={`${p.name}${known ? `, connu pour ${known}` : ''}`}
              style={[styles.card, { width: size + 28 }]}
            >
              <View style={[styles.photo, { width: size, height: size, borderRadius: size / 2 }]}>
                {photo ? (
                  <Image source={photo} style={StyleSheet.absoluteFill} contentFit="cover" transition={120} recyclingKey={photo} cachePolicy="memory-disk" />
                ) : (
                  <Text style={styles.letter}>{p.name.charAt(0)}</Text>
                )}
              </View>
              <Text style={[styles.name, isTV && styles.nameTV]} numberOfLines={2}>
                {p.name}
              </Text>
              <Text style={styles.known} numberOfLines={2}>
                {p.known_for_department === 'Directing' ? '🎬 Réalisation' : known || ' '}
              </Text>
            </Focusable>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 8,
  },
  title: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '800',
    paddingHorizontal: 16,
  },
  titleTV: {
    fontSize: 22,
    paddingHorizontal: 64,
  },
  list: {
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  listTV: {
    gap: 18,
    paddingHorizontal: 64,
  },
  card: {
    alignItems: 'center',
    gap: 6,
    padding: 6,
    borderRadius: 16,
  },
  photo: {
    overflow: 'hidden',
    backgroundColor: colors.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  letter: {
    color: colors.textMuted,
    fontSize: 32,
    fontWeight: '800',
  },
  name: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'center',
  },
  nameTV: {
    fontSize: 15,
  },
  known: {
    color: colors.textMuted,
    fontSize: 11,
    textAlign: 'center',
  },
});
