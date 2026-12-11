import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useEvent } from 'expo';
import type { AudioTrack, SubtitleTrack, VideoPlayer, VideoTrack } from 'expo-video';

import { Focusable } from '../Focusable';
import { playerControls } from './playerControls';
import { isCinemaCodecTrack, manualAudio } from './audioCompat';
import { LIVE_FORMAT_LABELS } from '@/services/playback';
import {
  capConnection,
  capHeightFor,
  describeEstimate,
  QUALITY_LABELS,
  QUALITY_PREFERENCES,
  qualityName,
  useBandwidthEstimate,
} from '@/services/player/adaptiveBitrateService';
import { updateDeviceSettings, useDeviceSettings, type LiveFormatPreference } from '@/storage/deviceSettings';
import { colors } from '@/theme';

export type TracksTab = 'audio' | 'subtitles' | 'quality';

const TABS: { key: TracksTab; label: string }[] = [
  { key: 'audio', label: 'Audio' },
  { key: 'subtitles', label: 'Sous-titres' },
  { key: 'quality', label: 'Qualité' },
];

const LANGUAGES: Record<string, string> = {
  fr: 'Français',
  fre: 'Français',
  fra: 'Français',
  en: 'Anglais',
  eng: 'Anglais',
  es: 'Espagnol',
  spa: 'Espagnol',
  de: 'Allemand',
  ger: 'Allemand',
  deu: 'Allemand',
  it: 'Italien',
  ita: 'Italien',
  pt: 'Portugais',
  por: 'Portugais',
  ar: 'Arabe',
  ara: 'Arabe',
  tr: 'Turc',
  tur: 'Turc',
  ja: 'Japonais',
  jpn: 'Japonais',
  und: 'Indéterminée',
};

function trackLabel(t: { label?: string; language?: string; name?: string }, index: number): string {
  const language = t.language ? LANGUAGES[t.language.toLowerCase().split('-')[0]] : undefined;
  const base = t.label?.trim() || t.name?.trim() || language || t.language?.toUpperCase();
  if (!base) return `Piste ${index + 1}`;
  // « English » + code « en » : on précise la langue en français.
  return language && !base.toLowerCase().includes(language.toLowerCase()) && base !== t.language ? `${base} · ${language}` : base;
}

const sameTrack = (
  a: { label?: string; language?: string; id?: string } | null,
  b: { label?: string; language?: string; id?: string },
) => !!a && (a.id && b.id ? a.id === b.id : a.label === b.label && a.language === b.language);

interface Option {
  key: string;
  label: string;
  detail?: string;
  selected: boolean;
  onSelect: () => void;
}

/** Qualités distinctes (hauteur), de la meilleure à la plus faible. */
function qualityLevels(tracks: VideoTrack[]): VideoTrack[] {
  const byHeight = new Map<number, VideoTrack>();
  for (const t of tracks) {
    if (t.isSupported === false || !t.size?.height) continue;
    const prev = byHeight.get(t.size.height);
    if (!prev || (t.peakBitrate ?? t.averageBitrate ?? 0) > (prev.peakBitrate ?? prev.averageBitrate ?? 0)) {
      byHeight.set(t.size.height, t);
    }
  }
  return [...byHeight.values()].sort((a, b) => b.size.height - a.size.height);
}

/** Piste par défaut : français si disponible, sinon la première du flux. */
function defaultAudioTrack(tracks: AudioTrack[]): AudioTrack | undefined {
  return tracks.find((t) => /^(fr|fre|fra)(-|$)/i.test(t.language ?? '')) ?? tracks[0];
}

const mbps = (t: VideoTrack) => {
  const bits = t.peakBitrate ?? t.averageBitrate;
  return bits ? `${(bits / 1_000_000).toFixed(1)} Mb/s` : undefined;
};

/**
 * Panneau « 🎛️ Pistes & Qualité » : onglets Audio, Sous-titres et Qualité
 * (plafond de résolution des flux adaptatifs ; format de la source en direct).
 * Navigable au doigt et au D-Pad (onglets en haut, choix en dessous).
 */
export function TracksPanel({
  player,
  isLive,
  isTV,
  onClose,
  onActivity,
}: {
  player: VideoPlayer;
  isLive: boolean;
  isTV: boolean;
  onClose: () => void;
  onActivity: () => void;
}) {
  const settings = useDeviceSettings();
  const [tab, setTab] = useState<TracksTab>('audio');
  const { availableAudioTracks } = useEvent(player, 'availableAudioTracksChange', {
    availableAudioTracks: player.availableAudioTracks,
  });
  const { audioTrack } = useEvent(player, 'audioTrackChange', {
    audioTrack: player.audioTrack,
  });
  const { availableSubtitleTracks } = useEvent(player, 'availableSubtitleTracksChange', {
    availableSubtitleTracks: player.availableSubtitleTracks,
  });
  const { subtitleTrack } = useEvent(player, 'subtitleTrackChange', {
    subtitleTrack: player.subtitleTrack,
  });
  const { videoTrack } = useEvent(player, 'videoTrackChange', {
    videoTrack: player.videoTrack,
  });
  const loaded = useEvent(player, 'sourceLoad');
  const videoTracks = loaded?.availableVideoTracks ?? player.availableVideoTracks;
  const estimate = useBandwidthEstimate();

  const levels = qualityLevels(videoTracks);
  const playing = videoTrack?.size?.height ? qualityName(videoTrack.size.height) : null;
  const activeCap = capHeightFor(settings.videoQuality, capConnection(estimate), settings.dataSaver);

  let options: Option[] = [];
  let header = '';
  let empty = '';
  if (tab === 'audio') {
    const fallback = defaultAudioTrack(availableAudioTracks);
    const auto = !manualAudio.has(player);
    options = availableAudioTracks.length
      ? [
          {
            key: 'auto',
            label: 'Auto / Défaut',
            detail: fallback ? `piste par défaut : ${trackLabel(fallback, availableAudioTracks.indexOf(fallback))}` : undefined,
            selected: auto,
            onSelect: () => {
              manualAudio.delete(player);
              if (fallback) playerControls.setAudioTrack(player, fallback);
            },
          },
          ...availableAudioTracks.map((t: AudioTrack, i) => ({
            key: `a${i}`,
            label: trackLabel(t, i),
            detail: isCinemaCodecTrack(t)
              ? 'son cinéma (TrueHD / DTS / E-AC3) : peut être illisible sur cet appareil'
              : undefined,
            selected: !auto && sameTrack(audioTrack, t),
            onSelect: () => {
              manualAudio.add(player);
              playerControls.setAudioTrack(player, t);
            },
          })),
        ]
      : [];
    if (availableAudioTracks.length === 0) empty = 'Aucune piste audio détectée pour le moment.';
    else if (availableAudioTracks.length < 2) empty = 'Une seule piste audio dans ce flux.';
  } else if (tab === 'subtitles') {
    options = [
      {
        key: 'off',
        label: 'Désactivés',
        selected: !subtitleTrack,
        onSelect: () => playerControls.setSubtitleTrack(player, null),
      },
      ...availableSubtitleTracks.map((t: SubtitleTrack, i) => ({
        key: `s${i}`,
        label: trackLabel(t, i),
        selected: sameTrack(subtitleTrack, t),
        onSelect: () => playerControls.setSubtitleTrack(player, t),
      })),
    ];
    if (availableSubtitleTracks.length === 0) empty = 'Aucun sous-titre intégré à ce flux.';
  } else {
    const adaptiveStream = levels.length > 1;
    header = [
      `En cours : ${playing ?? 'inconnue'}${videoTrack && mbps(videoTrack) ? ` (${mbps(videoTrack)})` : ''}`,
      `Débit : ${describeEstimate(estimate)}`,
    ].join(' · ');
    // Plafond appliqué au lecteur : la position de lecture est conservée.
    options = QUALITY_PREFERENCES.map((pref) => {
      const height = pref === 'auto' ? null : capHeightFor(pref, null, false);
      const offered = !adaptiveStream || pref === 'auto' || levels.some((t) => t.size.height <= (height ?? Infinity));
      return {
        key: `q:${pref}`,
        label: QUALITY_LABELS[pref],
        detail:
          pref === 'auto'
            ? `plafond actuel : ${activeCap ? qualityName(activeCap) : 'aucun (jusqu’à 4K)'} selon le débit`
            : offered
              ? undefined
              : 'aucune variante aussi basse : la plus faible sera utilisée',
        selected: settings.videoQuality === pref,
        onSelect: () => void updateDeviceSettings({ videoQuality: pref }),
      };
    });
    options.push({
      key: 'datasaver',
      label: '🍃 Économie de données',
      detail: 'connexion faible : qualité limitée à SD',
      selected: settings.dataSaver,
      onSelect: () => void updateDeviceSettings({ dataSaver: !settings.dataSaver }),
    });
    if (isLive) {
      // Format de la source en direct : le changer recharge la chaîne.
      options.push(
        ...(Object.keys(LIVE_FORMAT_LABELS) as LiveFormatPreference[]).map((f) => ({
          key: `f:${f}`,
          label: `Source : ${LIVE_FORMAT_LABELS[f]}`,
          detail: f === 'auto' ? 'HLS (.m3u8) privilégié en qualité Auto' : 'recharge la chaîne',
          selected: settings.liveFormat === f,
          onSelect: () => void updateDeviceSettings({ liveFormat: f }),
        })),
      );
    }
    if (!adaptiveStream) {
      const single = videoTrack ?? levels[0];
      empty = `Ce flux n’a qu’une seule qualité${
        single?.size?.height ? ` (${single.size.width}×${single.size.height})` : ''
      } : le choix s’applique aux flux adaptatifs (HLS).`;
    }
  }

  return (
    <View style={[styles.panel, isTV && styles.panelTv]}>
      <View style={styles.header}>
        <Text style={styles.title}>🎛️ Pistes & Qualité</Text>
        <Focusable onPress={onClose} style={styles.close} accessibilityLabel="Fermer le panneau Pistes et qualité">
          <Text style={styles.closeText}>✕</Text>
        </Focusable>
      </View>
      <View style={styles.tabs} accessibilityRole="tablist">
        {TABS.map((t) => {
          const isSelected = tab === t.key;
          return (
            <Focusable
              key={t.key}
              onPress={() => {
                setTab(t.key);
                onActivity();
              }}
              onFocus={() => {
                // TV : les onglets changent au simple passage du focus.
                if (isTV) setTab(t.key);
                onActivity();
              }}
              hasTVPreferredFocus={t.key === 'audio'}
              focusScale={1.03}
              accessibilityRole="tab"
              accessibilityLabel={t.label}
              accessibilityState={{ selected: isSelected }}
              style={[styles.tab, isSelected && styles.tabActive]}
            >
              <Text style={[styles.tabText, { color: isSelected ? '#0F172A' : '#F8FAFC' }]} numberOfLines={1}>
                {t.label}
              </Text>
            </Focusable>
          );
        })}
      </View>
      <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
        {header ? <Text style={styles.qualityInfo}>{header}</Text> : null}
        {options.map((o) => (
          <Focusable
            key={o.key}
            onPress={() => {
              o.onSelect();
              onActivity();
            }}
            onFocus={onActivity}
            focusScale={1.02}
            accessibilityRole="radio"
            accessibilityState={{ checked: o.selected }}
            accessibilityLabel={`${o.label}${o.detail ? `, ${o.detail}` : ''}`}
            style={[styles.option, o.selected && styles.optionActive]}
          >
            <Text style={styles.optionCheck}>{o.selected ? '✓' : ''}</Text>
            <View style={styles.optionTexts}>
              <Text style={styles.optionText} numberOfLines={1}>
                {o.label}
              </Text>
              {o.detail ? <Text style={styles.optionDetail}>{o.detail}</Text> : null}
            </View>
          </Focusable>
        ))}
        {empty ? <Text style={styles.empty}>{empty}</Text> : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    width: '46%',
    maxWidth: 440,
    minWidth: 280,
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 12,
    gap: 12,
    backgroundColor: 'rgba(10,10,18,0.94)',
    borderLeftWidth: 1,
    borderLeftColor: 'rgba(167,139,250,0.35)',
  },
  panelTv: {
    width: 460,
    maxWidth: 460,
    paddingHorizontal: 28,
    paddingTop: 32,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  title: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
  },
  close: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  closeText: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '800',
  },
  tabs: {
    flexDirection: 'row',
    gap: 8,
  },
  tab: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 42,
    paddingHorizontal: 6,
    backgroundColor: '#1E293B',
  },
  tabActive: {
    backgroundColor: '#F8FAFC',
  },
  tabText: {
    color: '#F8FAFC',
    fontSize: 15,
    fontWeight: '800',
    textAlign: 'center',
  },
  list: {
    flex: 1,
  },
  listContent: {
    gap: 8,
    paddingBottom: 12,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.06)',
  },
  optionActive: {
    backgroundColor: 'rgba(108,71,255,0.35)',
  },
  optionCheck: {
    width: 18,
    color: colors.text,
    fontSize: 16,
    fontWeight: '900',
  },
  optionTexts: {
    flex: 1,
    gap: 2,
  },
  optionText: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
  },
  optionDetail: {
    color: colors.textMuted,
    fontSize: 13,
  },
  qualityInfo: {
    color: colors.text,
    fontSize: 14,
    lineHeight: 20,
    paddingHorizontal: 4,
    paddingBottom: 4,
  },
  empty: {
    color: colors.textMuted,
    fontSize: 14,
    lineHeight: 20,
    paddingVertical: 8,
  },
});
