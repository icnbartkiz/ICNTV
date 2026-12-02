import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';

import { useDeviceType } from '@/hooks/useDeviceType';
import type { MediaDetails } from '@/services/metadata/mediaDetails';
import { colors } from '@/theme';
import { formatDuration } from '@/utils/mediaTitle';

interface MediaHeroProps {
  details: MediaDetails;
  /** Boutons d'action (Regarder, Bande-annonce, Favoris). */
  actions: ReactNode;
}

/** En-tête de fiche : backdrop avec dégradé, affiche HD, titre, méta, genres, synopsis. */
export function MediaHero({ details, actions }: MediaHeroProps) {
  const { isTV, width } = useDeviceType();
  const wide = isTV || width >= 700;
  const posterWidth = isTV ? 260 : wide ? 200 : 130;

  const meta = [
    details.year ? String(details.year) : null,
    formatDuration(details.durationMin),
    details.rating ? `★ ${details.rating.toFixed(1)}/10` : null,
  ].filter(Boolean);

  return (
    <View style={styles.root}>
      {details.backdrop || details.poster ? (
        <Image
          source={details.backdrop ?? details.poster}
          style={styles.backdrop}
          contentFit="cover"
          transition={250}
          // Sans backdrop, l'affiche floutée sert de fond.
          blurRadius={details.backdrop ? 0 : 30}
        />
      ) : null}
      <LinearGradient
        colors={['rgba(11,16,32,0.35)', 'rgba(11,16,32,0.85)', colors.background]}
        locations={[0, 0.55, 1]}
        style={styles.backdrop}
      />

      <View style={[styles.content, wide && styles.contentWide, isTV && styles.contentTV]}>
        <View style={[styles.posterBox, { width: posterWidth, height: posterWidth * 1.5 }]}>
          {details.poster ? (
            <Image source={details.poster} style={StyleSheet.absoluteFill} contentFit="cover" transition={200} />
          ) : (
            <Text style={styles.posterLetter}>{details.title.charAt(0)}</Text>
          )}
        </View>

        <View style={styles.info}>
          <Text style={[styles.title, isTV && styles.titleTV]}>{details.title}</Text>
          {details.originalTitle && details.originalTitle !== details.title ? (
            <Text style={styles.original}>{details.originalTitle}</Text>
          ) : null}
          {meta.length > 0 ? <Text style={styles.meta}>{meta.join('  ·  ')}</Text> : null}
          {details.genres.length > 0 ? (
            <View style={styles.genres}>
              {details.genres.slice(0, 5).map((g) => (
                <Text key={g} style={styles.genre}>
                  {g}
                </Text>
              ))}
            </View>
          ) : null}
          <View style={styles.actions}>{actions}</View>
          {details.overview ? (
            <Text style={[styles.overview, isTV && styles.overviewTV]}>{details.overview}</Text>
          ) : (
            <Text style={styles.muted}>Aucun synopsis disponible.</Text>
          )}
          {!details.enriched ? (
            <Text style={styles.muted}>
              {details.enrichmentError
                ? `Enrichissement TMDB indisponible : ${details.enrichmentError}`
                : 'Astuce : ajoutez une clé TMDB dans Paramètres pour le casting avec photos et la bande-annonce.'}
            </Text>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    position: 'relative',
  },
  backdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 520,
  },
  content: {
    padding: 16,
    paddingTop: 24,
    gap: 16,
    alignItems: 'flex-start',
  },
  contentWide: {
    flexDirection: 'row',
    gap: 28,
  },
  contentTV: {
    paddingHorizontal: 64,
    paddingTop: 48,
  },
  posterBox: {
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: colors.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  posterLetter: {
    color: colors.textMuted,
    fontSize: 48,
    fontWeight: '800',
  },
  info: {
    flex: 1,
    gap: 10,
    alignSelf: 'stretch',
  },
  title: {
    color: colors.text,
    fontSize: 26,
    fontWeight: '900',
  },
  titleTV: {
    fontSize: 38,
  },
  original: {
    color: colors.textMuted,
    fontSize: 15,
    fontStyle: 'italic',
  },
  meta: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '600',
  },
  genres: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  genre: {
    color: colors.text,
    fontSize: 12,
    backgroundColor: 'rgba(255,255,255,0.12)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    overflow: 'hidden',
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginVertical: 6,
  },
  overview: {
    color: colors.text,
    fontSize: 15,
    lineHeight: 22,
  },
  overviewTV: {
    fontSize: 18,
    lineHeight: 27,
    maxWidth: 1100,
  },
  muted: {
    color: colors.textMuted,
    fontSize: 13,
  },
});
