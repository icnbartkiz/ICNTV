import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';

import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { SegmentedTabs } from '@/components/SegmentedTabs';
import { SharingPicker } from '@/components/SharingPicker';
import { LoadingView } from '@/components/StateViews';
import { TextField } from '@/components/TextField';
import { useActiveProfile, useProfileList } from '@/context/ProfileContext';
import { clearCatalogCache } from '@/services/catalog';
import { clearEpgCache, getEpgSource, loadXmltvGuide } from '@/services/epg/epgService';
import { isLikelyValidUrl } from '@/services/http';
import {
  canManageSharing,
  describeSharing,
  getPlaylist,
  setPlaylistSharing,
  updatePlaylist,
} from '@/storage/playlistRepository';
import { colors } from '@/theme';
import type { LiveStreamFormat, Playlist, PlaylistSharing } from '@/types/models';
import { goBack } from '@/utils/navigation';

type EpgMode = 'api' | 'xmltv';

export default function EditPlaylistScreen() {
  const { playlistId } = useLocalSearchParams<{ playlistId: string }>();
  const profile = useActiveProfile();
  const [playlist, setPlaylist] = useState<Playlist | null>(null);

  useEffect(() => {
    void getPlaylist(profile.id, playlistId).then(setPlaylist);
  }, [profile.id, playlistId]);

  if (!playlist) return <LoadingView />;
  return <EditForm playlist={playlist} />;
}

function EditForm({ playlist }: { playlist: Playlist }) {
  const profile = useActiveProfile();
  const profiles = useProfileList();
  const canShare = canManageSharing(playlist, profile.id);
  const ownerId = playlist.ownerProfileId ?? profile.id;
  const [sharing, setSharing] = useState<PlaylistSharing>(playlist.sharedWith ?? [ownerId]);
  const ownerName = profiles.find((p) => p.id === playlist.ownerProfileId)?.name;
  const [name, setName] = useState(playlist.name);
  const [epgUrl, setEpgUrl] = useState(playlist.type === 'm3u' ? (playlist.epgUrl ?? '') : '');
  const [liveFormat, setLiveFormat] = useState<LiveStreamFormat>(
    playlist.type === 'xtream' ? (playlist.liveFormat ?? 'ts') : 'ts',
  );
  const [epgMode, setEpgMode] = useState<EpgMode>(
    playlist.type === 'xtream' && playlist.useXmltv ? 'xmltv' : 'api',
  );
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const draft = (): Playlist =>
    playlist.type === 'm3u'
      ? { ...playlist, name: name.trim() || playlist.name, epgUrl: epgUrl.trim() || undefined }
      : {
          ...playlist,
          name: name.trim() || playlist.name,
          liveFormat,
          useXmltv: epgMode === 'xmltv',
        };

  const testGuide = async () => {
    // Android TV : bouton jamais désactivé pendant l'action (focus conservé), appuis ignorés.
    if (testing) return;
    const next = draft();
    setTesting(true);
    setError(null);
    setResult(null);
    setProgress(0);
    try {
      const source = await getEpgSource(next);
      if (source.type !== 'xmltv') return;
      const guide = await loadXmltvGuide(next, source.url, {
        forceRefresh: true,
        onProgress: (n) => mounted.current && setProgress(n),
      });
      let count = 0;
      for (const list of guide.programmes.values()) count += list.length;
      if (mounted.current) {
        setResult(`${guide.programmes.size} chaînes, ${count.toLocaleString('fr-FR')} programmes (mis en cache 12 h).`);
      }
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : 'Guide indisponible.');
    } finally {
      if (mounted.current) setTesting(false);
    }
  };

  const save = async () => {
    if (saving) return;
    if (playlist.type === 'm3u' && epgUrl.trim() && !isLikelyValidUrl(epgUrl)) {
      setError('URL du guide EPG invalide.');
      return;
    }
    setSaving(true);
    const next = draft();
    await updatePlaylist(playlist.id, next);
    if (canShare) await setPlaylistSharing(playlist.id, sharing);
    if (next.type === 'xtream' && playlist.type === 'xtream' && next.liveFormat !== playlist.liveFormat) {
      clearCatalogCache(playlist.id); // les URLs des chaînes changent
    }
    const epgChanged =
      (next.type === 'm3u' && playlist.type === 'm3u' && next.epgUrl !== playlist.epgUrl) ||
      (next.type === 'xtream' && playlist.type === 'xtream' && next.useXmltv !== playlist.useXmltv);
    if (epgChanged && !result) clearEpgCache(playlist.id);
    goBack();
  };

  const canTest = playlist.type === 'm3u' ? isLikelyValidUrl(epgUrl) : epgMode === 'xmltv';

  return (
    <Screen scroll>
      <View style={styles.form}>
        <TextField label="Nom de la playlist" value={name} onChangeText={setName} hasTVPreferredFocus />

        {playlist.type === 'm3u' ? (
          <TextField
            label="URL du guide EPG (XMLTV)"
            value={epgUrl}
            onChangeText={(v) => {
              setEpgUrl(v);
              setResult(null);
            }}
            placeholder="http://exemple.com/epg.xml"
            autoCapitalize="none"
            keyboardType="url"
          />
        ) : (
          <>
            <Text style={styles.label}>Format des flux TV en direct</Text>
            <SegmentedTabs<LiveStreamFormat>
              value={liveFormat}
              onChange={setLiveFormat}
              options={[
                { value: 'ts', label: 'MPEG-TS (recommandé)' },
                { value: 'm3u8', label: 'HLS (.m3u8)' },
              ]}
            />
            <Text style={styles.label}>Source du guide TV</Text>
            <SegmentedTabs<EpgMode>
              value={epgMode}
              onChange={(m) => {
                setEpgMode(m);
                setResult(null);
              }}
              options={[
                { value: 'api', label: 'Par chaîne (léger)' },
                { value: 'xmltv', label: 'xmltv.php (complet, en cache)' },
              ]}
            />
            <Text style={styles.help}>
              « Par chaîne » interroge get_short_epg / get_simple_data_table à la demande.
              « xmltv.php » télécharge le guide complet une fois, puis le garde 12 h en cache.
            </Text>
          </>
        )}

        <Text style={styles.label}>Profils</Text>
        {canShare ? (
          <SharingPicker value={sharing} onChange={setSharing} ownerProfileId={ownerId} />
        ) : (
          <Text style={styles.help}>
            {describeSharing(playlist)}
            {ownerName ? ` · ajoutée par « ${ownerName} » (seul ce profil peut modifier le partage).` : '.'}
          </Text>
        )}

        {testing ? (
          <View style={styles.row}>
            <ActivityIndicator color={colors.text} />
            <Text style={styles.help}>
              Téléchargement du guide… {progress.toLocaleString('fr-FR')} programmes
            </Text>
          </View>
        ) : null}
        {result ? <Text style={styles.success}>✓ {result}</Text> : null}
        {error ? <Text style={styles.error}>⚠️ {error}</Text> : null}

        <View style={styles.row}>
          {canTest ? (
            <Button
              label="Télécharger / tester le guide"
              variant="secondary"
              onPress={() => void testGuide()}
              loading={testing}
            />
          ) : null}
          <Button label="Enregistrer" onPress={() => void save()} loading={saving} />
        </View>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  form: {
    gap: 14,
    maxWidth: 680,
  },
  label: {
    color: colors.textMuted,
    fontSize: 14,
    fontWeight: '600',
  },
  help: {
    color: colors.textMuted,
    fontSize: 13,
    lineHeight: 19,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 12,
  },
  success: {
    color: colors.success,
    fontSize: 14,
  },
  error: {
    color: colors.danger,
    fontSize: 14,
  },
});
