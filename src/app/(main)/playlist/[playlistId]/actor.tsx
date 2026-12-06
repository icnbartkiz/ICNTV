import { useEffect, useMemo, useState } from 'react';
import { FlatList, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { Image } from 'expo-image';

import { Focusable } from '@/components/Focusable';
import { FocusableCard } from '@/components/FocusableCard';
import { SegmentedTabs } from '@/components/SegmentedTabs';
import { ErrorView, LoadingView } from '@/components/StateViews';
import { useActiveProfile } from '@/context/ProfileContext';
import { useDeviceType } from '@/hooks/useDeviceType';
import { useParentalControl } from '@/hooks/useParentalControl';
import { usePinPrompt } from '@/hooks/usePinPrompt';
import { getCategories } from '@/services/catalog';
import { findByLocalCast, getMediaIndex, matchCredit, type IndexedMedia } from '@/services/mediaIndex';
import {
  getTmdbCombinedCredits,
  getTmdbPerson,
  hasTmdbKey,
  searchTmdbPerson,
  tmdbImage,
  type TmdbCredit,
  type TmdbPerson,
} from '@/services/metadata/tmdb';
import { getPlaylist } from '@/storage/playlistRepository';
import { colors } from '@/theme';
import type { Category, Playlist } from '@/types/models';
import { formatDate } from '@/utils/format';
import { parseYear } from '@/utils/mediaTitle';
import { goBack, openMediaDetail } from '@/utils/navigation';

type Params = { playlistId: string; name: string; tmdbId?: string; photo?: string };
type SortMode = 'popularity' | 'date';

interface Credit extends TmdbCredit {
  roles: string[];
}

interface ActorData {
  playlist: Playlist;
  person: TmdbPerson | null;
  credits: Credit[];
  /** Correspondances crédit TMDB -> élément de la playlist. */
  creditMatches: Map<string, IndexedMedia>;
  /** Tous les éléments de la playlist où la personne apparaît. */
  available: IndexedMedia[];
  categories: Map<string, Category>;
  tmdbEnabled: boolean;
  tmdbError?: string;
}

const creditKey = (c: TmdbCredit) => `${c.media_type}:${c.id}`;

/** Fusionne rôles multiples (acteur + réalisateur…) d'une même œuvre. */
function dedupeCredits(cast: TmdbCredit[], crew: TmdbCredit[]): Credit[] {
  const byKey = new Map<string, Credit>();
  for (const c of [...cast, ...crew.filter((k) => k.job === 'Director' || k.job === 'Creator')]) {
    if (c.media_type !== 'movie' && c.media_type !== 'tv') continue;
    const role = c.character ? c.character : c.job === 'Director' ? 'Réalisation' : c.job ? 'Création' : '';
    const existing = byKey.get(creditKey(c));
    if (existing) {
      if (role && !existing.roles.includes(role)) existing.roles.push(role);
    } else {
      byKey.set(creditKey(c), { ...c, roles: role ? [role] : [] });
    }
  }
  return [...byKey.values()];
}

const creditYear = (c: TmdbCredit) => parseYear(c.release_date || c.first_air_date);

export default function ActorDetailScreen() {
  const p = useLocalSearchParams<Params>();
  const profile = useActiveProfile();
  const { isTV } = useDeviceType();
  const { askPin, pinPrompt } = usePinPrompt();
  const parental = useParentalControl(p.playlistId, askPin);

  const [data, setData] = useState<ActorData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<SortMode>('popularity');
  const [bioExpanded, setBioExpanded] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      const playlist = await getPlaylist(profile.id, p.playlistId);
      if (!playlist) throw new Error('Playlist introuvable.');
      const [index, vodCats, seriesCats, tmdbEnabled] = await Promise.all([
        getMediaIndex(playlist),
        getCategories(playlist, 'vod').catch(() => []),
        getCategories(playlist, 'series').catch(() => []),
        hasTmdbKey(),
      ]);

      let person: TmdbPerson | null = null;
      let credits: Credit[] = [];
      let tmdbError: string | undefined;
      if (tmdbEnabled) {
        try {
          const id = p.tmdbId ? Number(p.tmdbId) : (await searchTmdbPerson(p.name))?.id;
          if (id) {
            const [details, combined] = await Promise.all([getTmdbPerson(id), getTmdbCombinedCredits(id)]);
            person = details;
            credits = dedupeCredits(combined.cast, combined.crew);
          }
        } catch (e) {
          tmdbError = e instanceof Error ? e.message : 'TMDB indisponible';
        }
      }

      // Croisement : crédits TMDB (ID ou titre + année) + casting connu localement.
      const creditMatches = new Map<string, IndexedMedia>();
      const available = new Map<string, IndexedMedia>();
      for (const c of credits) {
        const match = matchCredit(index, c);
        if (match) {
          creditMatches.set(creditKey(c), match);
          available.set(`${match.kind}:${match.item.id}`, match);
        }
      }
      for (const m of findByLocalCast(index, playlist.id, person?.name ?? p.name)) {
        available.set(`${m.kind}:${m.item.id}`, m);
      }

      const categories = new Map<string, Category>();
      for (const c of [...vodCats, ...seriesCats]) categories.set(`${c.kind}:${c.id}`, c);

      if (active) {
        setData({
          playlist,
          person,
          credits,
          creditMatches,
          available: [...available.values()],
          categories,
          tmdbEnabled,
          tmdbError,
        });
      }
    })().catch((e: unknown) => active && setError(e instanceof Error ? e.message : 'Erreur'));
    return () => {
      active = false;
    };
  }, [profile.id, p.playlistId, p.name, p.tmdbId]);

  /** Contenu d'une catégorie verrouillée (et non déverrouillée) : masqué. */
  const accessible = (m: IndexedMedia) => {
    const category = data?.categories.get(`${m.kind}:${m.item.categoryId}`);
    return !category || parental.isAccessible(category);
  };

  const available = (data?.available ?? []).filter(accessible);

  const sortedCredits = useMemo(() => {
    const list = [...(data?.credits ?? [])];
    if (sort === 'popularity') return list.sort((a, b) => b.popularity - a.popularity);
    return list.sort((a, b) => (creditYear(b) ?? 0) - (creditYear(a) ?? 0));
  }, [data?.credits, sort]);

  const open = (m: IndexedMedia) => {
    const category = data?.categories.get(`${m.kind}:${m.item.categoryId}`);
    if (data) openMediaDetail(data.playlist, m.item, category?.name);
  };

  if (error) return <ErrorView message={error} onRetry={() => goBack()} />;
  if (!data || !parental.ready) {
    return (
      <View style={styles.root}>
        <Stack.Screen options={{ title: p.name }} />
        <LoadingView label="Recherche de la filmographie…" />
      </View>
    );
  }

  const { person } = data;
  const photo = tmdbImage(person?.profile_path, 'h632') ?? (p.photo || undefined);
  const born = person?.birthday ? formatDate(Date.parse(person.birthday)) : null;
  const died = person?.deathday ? formatDate(Date.parse(person.deathday)) : null;
  const posterW = isTV ? 170 : 120;

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ title: person?.name ?? p.name }} />
      <ScrollView contentContainerStyle={[styles.content, isTV && styles.contentTV]}>
        <View style={[styles.header, (isTV || data.person) && styles.headerRow]}>
          <View style={[styles.portrait, isTV && styles.portraitTV]}>
            {photo ? (
              <Image source={photo} style={StyleSheet.absoluteFill} contentFit="cover" transition={200} />
            ) : (
              <Text style={styles.portraitLetter}>{p.name.charAt(0)}</Text>
            )}
          </View>
          <View style={styles.identity}>
            <Text style={[styles.name, isTV && styles.nameTV]}>{person?.name ?? p.name}</Text>
            {person?.known_for_department ? (
              <Text style={styles.muted}>
                {person.known_for_department === 'Directing' ? 'Réalisation' : person.known_for_department === 'Acting' ? 'Acteur / Actrice' : person.known_for_department}
              </Text>
            ) : null}
            {born ? (
              <Text style={styles.meta}>
                Naissance : {born}
                {person?.place_of_birth ? ` · ${person.place_of_birth}` : ''}
              </Text>
            ) : null}
            {died ? <Text style={styles.meta}>Décès : {died}</Text> : null}
            {person?.biography ? (
              <Focusable
                onPress={() => setBioExpanded((v) => !v)}
                focusScale={1}
                hasTVPreferredFocus={available.length === 0}
                accessibilityLabel="Biographie, appuyer pour développer"
                style={styles.bio}
              >
                <Text style={styles.bioText} numberOfLines={bioExpanded ? undefined : isTV ? 6 : 5}>
                  {person.biography}
                </Text>
                <Text style={styles.more}>{bioExpanded ? 'Réduire' : 'Lire la suite'}</Text>
              </Focusable>
            ) : !data.tmdbEnabled ? (
              <Text style={styles.muted}>
                Ajoutez une clé TMDB dans Paramètres pour la photo HD, la biographie et la filmographie complète.
              </Text>
            ) : data.tmdbError ? (
              <Text style={styles.muted}>TMDB indisponible : {data.tmdbError}</Text>
            ) : null}
          </View>
        </View>

        <Text style={styles.section}>Disponible dans votre playlist ({available.length})</Text>
        {available.length === 0 ? (
          <Text style={styles.muted}>
            {data.tmdbEnabled
              ? 'Aucun titre de votre playlist ne correspond à cette personne.'
              : 'Aucune correspondance trouvée avec les informations de la playlist.'}
          </Text>
        ) : (
          <FlatList
            horizontal
            data={available}
            keyExtractor={(m) => `${m.kind}:${m.item.id}`}
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.row}
            renderItem={({ item: m, index }) => (
              <FocusableCard
                variant="poster"
                isTV={isTV}
                title={m.item.name}
                subtitle={m.kind === 'vod' ? 'Film' : 'Série'}
                imageUri={m.item.logo}
                rating={m.rating}
                color={colors.surfaceAlt}
                hasTVPreferredFocus={index === 0}
                onPress={() => open(m)}
                style={{ width: posterW, height: posterW * 1.5 }}
              />
            )}
          />
        )}

        <View style={styles.sectionHeader}>
          <Text style={styles.section}>Filmographie complète</Text>
          {sortedCredits.length > 0 ? (
            <SegmentedTabs<SortMode>
              value={sort}
              onChange={setSort}
              options={[
                { value: 'popularity', label: 'Popularité' },
                { value: 'date', label: 'Date' },
              ]}
            />
          ) : null}
        </View>
        {sortedCredits.length > 0 ? (
          <FlatList
            horizontal
            data={sortedCredits}
            keyExtractor={creditKey}
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.row}
            initialNumToRender={8}
            windowSize={5}
            renderItem={({ item: c }) => {
              const match = data.creditMatches.get(creditKey(c));
              const playable = match && accessible(match) ? match : undefined;
              const year = creditYear(c);
              return (
                <FocusableCard
                  variant="poster"
                  isTV={isTV}
                  title={c.title ?? c.name ?? ''}
                  subtitle={[year, c.media_type === 'tv' ? 'Série' : null, c.roles[0]].filter(Boolean).join(' · ')}
                  imageUri={tmdbImage(c.poster_path, 'w342')}
                  color={colors.surface}
                  badge={playable ? 'Disponible' : undefined}
                  rating={c.vote_average}
                  onPress={playable ? () => open(playable) : undefined}
                  style={{ width: posterW, height: posterW * 1.5, opacity: playable ? 1 : 0.75 }}
                />
              );
            }}
          />
        ) : (
          // Sans TMDB : regroupement local des métadonnées de la playlist.
          <Text style={styles.muted}>
            {data.tmdbEnabled
              ? 'Filmographie indisponible sur TMDB.'
              : `Sans clé TMDB, la filmographie se limite aux ${available.length} titre(s) de la playlist dont le casting mentionne cette personne.`}
          </Text>
        )}
      </ScrollView>
      {pinPrompt}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    padding: 16,
    gap: 14,
    paddingBottom: 48,
  },
  contentTV: {
    paddingHorizontal: 64,
    paddingVertical: 32,
  },
  header: {
    gap: 18,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  portrait: {
    width: 130,
    aspectRatio: 2 / 3,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: colors.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  portraitTV: {
    width: 240,
  },
  portraitLetter: {
    color: colors.textMuted,
    fontSize: 48,
    fontWeight: '800',
  },
  identity: {
    flex: 1,
    gap: 6,
  },
  name: {
    color: colors.text,
    fontSize: 26,
    fontWeight: '900',
  },
  nameTV: {
    fontSize: 38,
  },
  meta: {
    color: colors.text,
    fontSize: 14,
  },
  muted: {
    color: colors.textMuted,
    fontSize: 13,
    lineHeight: 19,
  },
  bio: {
    padding: 8,
    borderRadius: 10,
    marginTop: 4,
  },
  bioText: {
    color: colors.text,
    fontSize: 15,
    lineHeight: 22,
  },
  more: {
    color: colors.focus,
    fontSize: 13,
    fontWeight: '700',
    marginTop: 4,
  },
  sectionHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginTop: 8,
  },
  section: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
    marginTop: 8,
  },
  row: {
    gap: 14,
    paddingVertical: 12,
    paddingHorizontal: 6,
  },
});
