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
import { findPersonInCatalog, loadDiscoveryCatalog, type DiscoveryItem } from '@/services/discovery';
import {
  buildFilmography,
  filmographyKey,
  getTmdbCombinedCredits,
  getTmdbPerson,
  hasTmdbKey,
  searchTmdbPerson,
  tmdbImage,
  type FilmographyCredit,
  type TmdbCredit,
  type TmdbPerson,
} from '@/services/metadata/tmdb';
import { colors } from '@/theme';
import { LIST_PERFORMANCE } from '@/utils/listPerformance';
import { openDetail } from '@/utils/discoveryNavigation';
import { formatDate } from '@/utils/format';
import { parseYear } from '@/utils/mediaTitle';
import { goBack } from '@/utils/navigation';
import { runAfterTransition } from '@/utils/afterTransition';

/** `playlistId` : playlist d'origine (mise en avant), ou `all` depuis la recherche globale. */
type Params = { playlistId: string; name: string; tmdbId?: string; photo?: string };
type SortMode = 'popularity' | 'date';
/** « Disponibles sur ICNTV » (correspondances exactes) ou « Filmographie complète ». */
type ViewMode = 'available' | 'all';

const AVAILABLE_BADGE = '✓ Disponible dans votre catalogue';
const ROW_GAP = 14;
const ROW_PADDING = 6;

type Credit = FilmographyCredit;

interface ActorData {
  person: TmdbPerson | null;
  /** Filmographie nettoyée, déjà triée par notoriété décroissante. */
  credits: Credit[];
  /** Correspondances crédit TMDB (`movie:123`) -> titre disponible (toutes playlists du profil). */
  creditMatches: Map<string, DiscoveryItem>;
  /** Tous les titres disponibles où la personne apparaît. */
  available: DiscoveryItem[];
  /** Plusieurs playlists : nom de la playlist affiché sur les cartes. */
  multiPlaylist: boolean;
  tmdbEnabled: boolean;
  tmdbError?: string;
}

/** Clé utilisée par `findPersonInCatalog` pour les correspondances. */
const matchKey = (c: TmdbCredit) => `${c.media_type}:${c.id}`;

const creditYear = (c: TmdbCredit) => parseYear(c.release_date || c.first_air_date);

export default function ActorDetailScreen() {
  const p = useLocalSearchParams<Params>();
  const profile = useActiveProfile();
  const { isTV } = useDeviceType();

  const [data, setData] = useState<ActorData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<SortMode>('popularity');
  /** `null` : automatique (« Disponibles » s'il y en a, sinon la filmographie complète). */
  const [chosenView, setView] = useState<ViewMode | null>(null);
  const [bioExpanded, setBioExpanded] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      // Catalogue autorisé du profil : toutes ses playlists, catégories verrouillées exclues.
      const [catalog, tmdbEnabled] = await Promise.all([loadDiscoveryCatalog(profile.id), hasTmdbKey()]);

      let person: TmdbPerson | null = null;
      let credits: Credit[] = [];
      let tmdbError: string | undefined;
      if (tmdbEnabled) {
        try {
          const id = p.tmdbId ? Number(p.tmdbId) : (await searchTmdbPerson(p.name))?.id;
          if (id) {
            const [details, combined] = await Promise.all([getTmdbPerson(id), getTmdbCombinedCredits(id)]);
            person = details;
            // Rôles uniquement (plus réalisation / création pour un réalisateur),
            // sans talk-shows, journaux, télé-réalité ni apparitions « soi-même ».
            credits = buildFilmography(
              combined.cast,
              details.known_for_department === 'Directing' ? combined.crew : [],
            );
          }
        } catch (e) {
          tmdbError = e instanceof Error ? e.message : 'TMDB indisponible';
        }
      }

      // Croisement : crédits TMDB (ID ou titre + année) + casting connu localement,
      // dans toutes les playlists (celle d'origine en premier).
      const { matches, available } = findPersonInCatalog(
        catalog,
        credits,
        person?.name ?? p.name,
        p.playlistId === 'all' ? undefined : p.playlistId,
      );

      if (active) {
        setData({
          person,
          credits,
          creditMatches: matches,
          available,
          multiPlaylist: catalog.playlists.length > 1,
          tmdbEnabled,
          tmdbError,
        });
      }
    };
    // Croisement catalogue complet + TMDB (calcul lourd) : lancé après l'animation d'ouverture.
    const cancel = runAfterTransition(() => {
      load().catch((e: unknown) => active && setError(e instanceof Error ? e.message : 'Erreur'));
    });
    return () => {
      active = false;
      cancel();
    };
  }, [profile.id, p.playlistId, p.name, p.tmdbId]);

  const available = data?.available ?? [];

  const sortedCredits = useMemo(() => {
    const list = [...(data?.credits ?? [])];
    // « Popularité » : ordre de notoriété calculé par buildFilmography (votes + popularité).
    if (sort === 'popularity') return list;
    return list.sort((a, b) => (creditYear(b) ?? 0) - (creditYear(a) ?? 0));
  }, [data?.credits, sort]);

  const open = (m: DiscoveryItem) => openDetail(m);
  const view: ViewMode = chosenView ?? (available.length === 0 && (data?.credits.length ?? 0) > 0 ? 'all' : 'available');

  if (error) return <ErrorView message={error} onRetry={() => goBack()} />;
  if (!data) {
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

        <View style={styles.sectionHeader}>
          <SegmentedTabs<ViewMode>
            value={view}
            onChange={setView}
            options={[
              { value: 'available', label: `✅ Disponibles sur ICNTV (${available.length})` },
              { value: 'all', label: `🎬 Filmographie complète (${sortedCredits.length})` },
            ]}
          />
          {view === 'all' && sortedCredits.length > 0 ? (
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

        {view === 'available' ? (
          available.length === 0 ? (
            <Text style={styles.muted}>
              {data.tmdbEnabled
                ? 'Aucun titre de vos playlists ne correspond exactement à la filmographie de cette personne.'
                : 'Aucune correspondance trouvée avec les informations de la playlist.'}
            </Text>
          ) : (
            <FlatList
              horizontal
              data={available}
              keyExtractor={(m) => m.key}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.row}
              getItemLayout={(_, index) => ({ length: posterW + ROW_GAP, offset: ROW_PADDING + (posterW + ROW_GAP) * index, index })}
              {...LIST_PERFORMANCE}
              renderItem={({ item: m, index }) => (
                <FocusableCard
                  variant="poster"
                  isTV={isTV}
                  title={m.title}
                  subtitle={[m.kind === 'vod' ? 'Film' : 'Série', m.year, data.multiPlaylist ? m.playlist.name : null]
                    .filter(Boolean)
                    .join(' · ')}
                  imageUri={m.poster}
                  rating={m.rating}
                  color={colors.surfaceAlt}
                  badge={AVAILABLE_BADGE}
                  hasTVPreferredFocus={index === 0}
                  onPress={() => open(m)}
                  style={{ width: posterW, height: posterW * 1.5 }}
                />
              )}
            />
          )
        ) : sortedCredits.length > 0 ? (
          <FlatList
            horizontal
            data={sortedCredits}
            keyExtractor={filmographyKey}
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.row}
            getItemLayout={(_, index) => ({ length: posterW + ROW_GAP, offset: ROW_PADDING + (posterW + ROW_GAP) * index, index })}
            {...LIST_PERFORMANCE}
            renderItem={({ item: c }) => {
              // Uniquement les correspondances exactes (ID TMDB ou titre complet identique).
              const match = data.creditMatches.get(matchKey(c));
              const year = creditYear(c);
              return (
                <FocusableCard
                  variant="poster"
                  isTV={isTV}
                  title={c.title ?? c.name ?? ''}
                  subtitle={[year, c.media_type === 'tv' ? 'Série' : null, c.roles.join(' / ')].filter(Boolean).join(' · ')}
                  imageUri={tmdbImage(c.poster_path, 'w342')}
                  color={colors.surface}
                  badge={match ? AVAILABLE_BADGE : undefined}
                  rating={c.vote_average}
                  onPress={match ? () => open(match) : undefined}
                  style={{ width: posterW, height: posterW * 1.5, opacity: match ? 1 : 0.75 }}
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
    gap: ROW_GAP,
    paddingVertical: 12,
    paddingHorizontal: ROW_PADDING,
  },
});
