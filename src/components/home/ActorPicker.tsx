import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';

import { Focusable } from '@/components/Focusable';
import { TextField } from '@/components/TextField';
import { findPersonInCatalog, type DiscoveryCatalog, type PersonFilter } from '@/services/discovery';
import {
  getTmdbCombinedCredits,
  hasTmdbKey,
  knownForLabel,
  searchTmdbPeople,
  tmdbImage,
  type TmdbPersonHit,
} from '@/services/metadata/tmdb';
import { colors } from '@/theme';

const SEARCH_DEBOUNCE_MS = 350;
const MAX_SUGGESTIONS = 6;

interface ActorPickerProps {
  catalog: DiscoveryCatalog | null;
  value: PersonFilter | null;
  onChange: (person: PersonFilter | null) => void;
}

/**
 * « 🎭 Avec l'acteur… » : autocomplétion TMDB (/search/person), puis croisement
 * de la filmographie (/person/{id}/combined_credits) avec le catalogue du profil.
 * D-Pad : champ (clavier virtuel) -> suggestions en dessous -> filtres suivants.
 */
export function ActorPicker({ catalog, value, onChange }: ActorPickerProps) {
  const [tmdb, setTmdb] = useState<boolean | null>(null);
  const [query, setQuery] = useState('');
  /** Dernière réponse TMDB, associée à la requête qui l'a produite. */
  const [response, setResponse] = useState<{ query: string; people: TmdbPersonHit[]; failed?: boolean } | null>(null);
  /** Acteur choisi pendant cette ouverture : la puce reprend le focus D-Pad (le champ disparaît). */
  const [justSelected, setJustSelected] = useState(false);
  const [resolving, setResolving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void hasTmdbKey().then((v) => active && setTmdb(v));
    return () => {
      active = false;
    };
  }, []);

  const q = query.trim();
  const wanted = tmdb === true && q.length >= 2;

  // Autocomplétion en direct, avec debounce.
  useEffect(() => {
    if (!wanted) return;
    let active = true;
    const timer = setTimeout(() => {
      searchTmdbPeople(q, MAX_SUGGESTIONS)
        .then((people) => active && setResponse({ query: q, people }))
        .catch(() => active && setResponse({ query: q, people: [], failed: true }));
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [q, wanted]);

  const current = wanted && response?.query === q ? response : null;
  const results = current?.people ?? [];
  const searching = wanted && !current;
  const searchFailed = !!current?.failed;

  const select = async (person: TmdbPersonHit) => {
    if (!catalog) return;
    setResolving(person.name);
    setError(null);
    try {
      const { cast, crew } = await getTmdbCombinedCredits(person.id);
      const credits = [...cast, ...crew.filter((c) => c.job === 'Director' || c.job === 'Creator')];
      const { available } = findPersonInCatalog(catalog, credits, person.name);
      onChange({
        id: person.id,
        name: person.name,
        photo: tmdbImage(person.profile_path, 'w185'),
        keys: new Set(available.map((i) => i.key)),
      });
      setQuery('');
      setJustSelected(true);
    } catch {
      setError(`Filmographie de ${person.name} indisponible.`);
    } finally {
      setResolving(null);
    }
  };

  if (tmdb === false) {
    return (
      <Text style={styles.muted}>
        Ajoutez une clé TMDB dans Paramètres pour filtrer par acteur ou réalisateur.
      </Text>
    );
  }

  if (value) {
    return (
      <View style={styles.selectedRow}>
        <Focusable
          onPress={() => onChange(null)}
          hasTVPreferredFocus={justSelected}
          focusScale={1.04}
          accessibilityLabel={`Retirer le filtre acteur ${value.name}`}
          style={styles.selected}
        >
          <Avatar uri={value.photo} name={value.name} />
          <Text style={styles.selectedName} numberOfLines={1}>
            🎭 Avec {value.name}
          </Text>
          <Text style={styles.remove}>✕</Text>
        </Focusable>
        <Text style={styles.muted}>
          {value.keys.size.toLocaleString('fr-FR')} titre{value.keys.size > 1 ? 's' : ''} dans vos playlists
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <TextField
        label=""
        value={query}
        onChangeText={setQuery}
        placeholder="🎭 Avec l’acteur… (ex. Tom Cruise)"
        autoCapitalize="words"
        returnKeyType="search"
        accessibilityLabel="Filtrer par acteur ou réalisateur"
      />
      {resolving ? (
        <View style={styles.status}>
          <ActivityIndicator color={colors.primary} />
          <Text style={styles.muted}>Croisement de la filmographie de {resolving}…</Text>
        </View>
      ) : searching ? (
        <View style={styles.status}>
          <ActivityIndicator color={colors.primary} />
          <Text style={styles.muted}>Recherche…</Text>
        </View>
      ) : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {searchFailed ? <Text style={styles.error}>Recherche TMDB indisponible.</Text> : null}
      {!resolving && results.length > 0 ? (
        <View style={styles.suggestions}>
          {results.map((p) => {
            const known = knownForLabel(p);
            return (
              <Focusable
                key={p.id}
                onPress={() => void select(p)}
                focusScale={1.02}
                accessibilityLabel={`Choisir ${p.name}`}
                style={styles.suggestion}
              >
                <Avatar uri={tmdbImage(p.profile_path, 'w185')} name={p.name} />
                <View style={styles.texts}>
                  <Text style={styles.name} numberOfLines={1}>
                    {p.name}
                  </Text>
                  {known ? (
                    <Text style={styles.muted} numberOfLines={1}>
                      {p.known_for_department === 'Directing' ? 'Réalisation · ' : ''}
                      {known}
                    </Text>
                  ) : null}
                </View>
              </Focusable>
            );
          })}
        </View>
      ) : current && !searchFailed && !error ? (
        <Text style={styles.muted}>Aucune personne trouvée pour « {q} ».</Text>
      ) : null}
    </View>
  );
}

function Avatar({ uri, name }: { uri?: string; name: string }) {
  return (
    <View style={styles.avatar}>
      {uri ? (
        <Image source={uri} style={StyleSheet.absoluteFill} contentFit="cover" transition={120} recyclingKey={uri} cachePolicy="memory-disk" />
      ) : (
        <Text style={styles.avatarLetter}>{name.charAt(0)}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 8,
  },
  status: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  suggestions: {
    gap: 6,
  },
  suggestion: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 12,
    backgroundColor: colors.surfaceAlt,
  },
  texts: {
    flex: 1,
    minWidth: 0,
  },
  name: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
  },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    overflow: 'hidden',
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarLetter: {
    color: colors.textMuted,
    fontSize: 18,
    fontWeight: '800',
  },
  selectedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 12,
  },
  selected: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingLeft: 6,
    paddingRight: 14,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#3A7BD5',
    borderWidth: 2,
    borderColor: '#00D2FF',
    maxWidth: 360,
  },
  selectedName: {
    flexShrink: 1,
    color: colors.text,
    fontSize: 15,
    fontWeight: '800',
  },
  remove: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '900',
  },
  muted: {
    color: colors.textMuted,
    fontSize: 13,
  },
  error: {
    color: colors.warning,
    fontSize: 13,
  },
});
