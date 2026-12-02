import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';

import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { SegmentedTabs } from '@/components/SegmentedTabs';
import { TextField } from '@/components/TextField';
import { useActiveProfile } from '@/context/ProfileContext';
import { primeM3UCache } from '@/services/catalog';
import { isLikelyValidUrl, NetworkError } from '@/services/http';
import { fetchAndParseM3U, type M3UParseResult } from '@/services/m3uParser';
import { createXtreamClient, normalizeXtreamServerUrl } from '@/services/xtreamApi';
import { addPlaylist } from '@/storage/playlistRepository';
import { colors } from '@/theme';
import type { XtreamAccountInfo } from '@/types/models';
import { describeAccount } from '@/utils/format';
import { createId } from '@/utils/id';

type Tab = 'xtream' | 'm3u';

const errorMessage = (error: unknown) =>
  error instanceof NetworkError || error instanceof Error ? error.message : 'Erreur inconnue.';

const hostOf = (url: string) => url.replace(/^https?:\/\//i, '').split(/[/:?]/)[0];

export default function AddPlaylistScreen() {
  const [tab, setTab] = useState<Tab>('xtream');
  return (
    <Screen scroll>
      <SegmentedTabs<Tab>
        value={tab}
        onChange={setTab}
        hasTVPreferredFocus
        options={[
          { value: 'xtream', label: 'Xtream Codes API' },
          { value: 'm3u', label: 'Playlist M3U / M3U8' },
        ]}
      />
      {tab === 'xtream' ? <XtreamForm /> : <M3UForm />}
    </Screen>
  );
}

// --- Xtream Codes -------------------------------------------------------------

function XtreamForm() {
  const profile = useActiveProfile();
  const [name, setName] = useState('');
  const [server, setServer] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [account, setAccount] = useState<XtreamAccountInfo | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Toute modification invalide le test précédent.
  const edit = (setter: (v: string) => void) => (value: string) => {
    setter(value);
    setAccount(null);
    setError(null);
  };

  const canTest = server.trim() && username.trim() && password;

  const testConnection = async () => {
    if (!isLikelyValidUrl(server)) {
      setError('URL du serveur invalide (ex. http://exemple.com:8080).');
      return;
    }
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    setChecking(true);
    setError(null);
    setAccount(null);
    try {
      const client = createXtreamClient({ serverUrl: server, username, password });
      const result = await client.authenticate({ signal: abortRef.current.signal });
      setAccount(result.account);
    } catch (e) {
      if (!(e instanceof NetworkError && e.code === 'aborted')) setError(errorMessage(e));
    } finally {
      setChecking(false);
    }
  };

  const save = async () => {
    if (!account) return;
    setSaving(true);
    try {
      const serverUrl = normalizeXtreamServerUrl(server);
      await addPlaylist(
        profile.id,
        {
          id: createId(),
          type: 'xtream',
          name: name.trim() || hostOf(serverUrl),
          serverUrl,
          account,
          createdAt: Date.now(),
        },
        { type: 'xtream', username: username.trim(), password },
      );
      router.back();
    } catch (e) {
      setError(errorMessage(e));
      setSaving(false);
    }
  };

  const summary = account ? describeAccount(account) : null;

  return (
    <View style={styles.form}>
      <TextField label="Nom de la playlist" value={name} onChangeText={setName} placeholder="Mon abonnement" />
      <TextField
        label="URL du serveur"
        value={server}
        onChangeText={edit(setServer)}
        placeholder="http://exemple.com:8080"
        autoCapitalize="none"
        keyboardType="url"
      />
      <TextField
        label="Identifiant (username)"
        value={username}
        onChangeText={edit(setUsername)}
        autoCapitalize="none"
      />
      <TextField
        label="Mot de passe (password)"
        value={password}
        onChangeText={edit(setPassword)}
        autoCapitalize="none"
        secureTextEntry
      />

      {error ? <Text style={styles.error}>⚠️ {error}</Text> : null}

      {account && summary ? (
        <View style={styles.statusCard}>
          <Text style={styles.statusTitle}>Connexion réussie</Text>
          <StatusLine label="État du compte" value={summary.label} tone={summary.tone} />
          <StatusLine label="Expiration" value={summary.expiry} />
          {account.maxConnections !== null ? (
            <StatusLine
              label="Connexions"
              value={`${account.activeConnections ?? 0} / ${account.maxConnections}`}
            />
          ) : null}
          {summary.tone === 'danger' ? (
            <Text style={styles.warning}>
              Le compte n’est pas actif : la playlist peut être enregistrée mais les flux ne seront
              probablement pas lisibles.
            </Text>
          ) : null}
        </View>
      ) : null}

      <View style={styles.actions}>
        <Button
          label="Tester la connexion"
          variant={account ? 'secondary' : 'primary'}
          onPress={() => void testConnection()}
          loading={checking}
          disabled={!canTest}
        />
        {account ? (
          <Button
            label="Enregistrer la playlist"
            onPress={() => void save()}
            loading={saving}
            hasTVPreferredFocus
          />
        ) : null}
      </View>
    </View>
  );
}

// --- M3U ----------------------------------------------------------------------

function M3UForm() {
  const profile = useActiveProfile();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [epgUrl, setEpgUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<M3UParseResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const load = async () => {
    if (!isLikelyValidUrl(url)) {
      setError('URL invalide (ex. http://exemple.com/playlist.m3u).');
      return;
    }
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    setLoading(true);
    setProgress(0);
    setError(null);
    setResult(null);
    try {
      const parsed = await fetchAndParseM3U(url, {
        signal: abortRef.current.signal,
        onProgress: setProgress,
      });
      setResult(parsed);
      // Guide déclaré dans l'en-tête (#EXTM3U url-tvg="…") : proposé par défaut.
      if (parsed.epgUrl) setEpgUrl((current) => current || parsed.epgUrl!);
    } catch (e) {
      if (!(e instanceof NetworkError && e.code === 'aborted')) setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  const cancel = () => abortRef.current?.abort();

  const save = async () => {
    if (!result) return;
    if (epgUrl.trim() && !isLikelyValidUrl(epgUrl)) {
      setError('URL du guide EPG invalide.');
      return;
    }
    setSaving(true);
    try {
      const id = createId();
      await addPlaylist(
        profile.id,
        {
          id,
          type: 'm3u',
          name: name.trim() || hostOf(url),
          entryCount: result.entries.length,
          epgUrl: epgUrl.trim() || undefined,
          createdAt: Date.now(),
        },
        { type: 'm3u', url: url.trim() },
      );
      primeM3UCache(id, result); // évite un second téléchargement à l'ouverture
      router.back();
    } catch (e) {
      setError(errorMessage(e));
      setSaving(false);
    }
  };

  const kindCounts = useMemo(() => {
    if (!result) return null;
    const counts = { live: 0, vod: 0, series: 0 };
    for (const entry of result.entries) counts[entry.kind]++;
    return counts;
  }, [result]);

  return (
    <View style={styles.form}>
      <TextField label="Nom de la playlist" value={name} onChangeText={setName} placeholder="Ma playlist" />
      <TextField
        label="URL M3U / M3U8"
        value={url}
        onChangeText={(v) => {
          setUrl(v);
          setResult(null);
          setError(null);
        }}
        placeholder="http://exemple.com/get.php?username=…&type=m3u_plus"
        autoCapitalize="none"
        keyboardType="url"
      />
      <TextField
        label="URL du guide EPG XMLTV (optionnel)"
        value={epgUrl}
        onChangeText={setEpgUrl}
        placeholder="http://exemple.com/epg.xml"
        autoCapitalize="none"
        keyboardType="url"
      />

      {error ? <Text style={styles.error}>⚠️ {error}</Text> : null}

      {loading ? (
        <View style={styles.progress}>
          <ActivityIndicator color={colors.text} />
          <Text style={styles.progressText}>
            Analyse en cours… {progress.toLocaleString('fr-FR')} entrées
          </Text>
          <Button label="Annuler" variant="ghost" onPress={cancel} />
        </View>
      ) : null}

      {result && kindCounts ? (
        <View style={styles.statusCard}>
          <Text style={styles.statusTitle}>Playlist chargée</Text>
          <StatusLine label="Entrées" value={result.entries.length.toLocaleString('fr-FR')} />
          <StatusLine label="Groupes" value={String(result.groups.length)} />
          <StatusLine
            label="Répartition"
            value={`${kindCounts.live} TV · ${kindCounts.vod} films · ${kindCounts.series} séries`}
          />
          {result.epgUrl ? <StatusLine label="Guide EPG" value="Détecté" /> : null}
        </View>
      ) : null}

      <View style={styles.actions}>
        <Button
          label="Charger la playlist"
          variant={result ? 'secondary' : 'primary'}
          onPress={() => void load()}
          disabled={!url.trim() || loading}
        />
        {result ? (
          <Button
            label="Enregistrer la playlist"
            onPress={() => void save()}
            loading={saving}
            hasTVPreferredFocus
          />
        ) : null}
      </View>
    </View>
  );
}

function StatusLine({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: 'success' | 'warning' | 'danger';
}) {
  return (
    <View style={styles.statusLine}>
      <Text style={styles.statusLabel}>{label}</Text>
      <Text style={[styles.statusValue, tone && { color: colors[tone] }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  form: {
    gap: 14,
    maxWidth: 640,
  },
  error: {
    color: colors.danger,
    fontSize: 15,
  },
  warning: {
    color: colors.warning,
    fontSize: 13,
    marginTop: 4,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginTop: 4,
  },
  progress: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flexWrap: 'wrap',
  },
  progressText: {
    color: colors.textMuted,
    fontSize: 15,
  },
  statusCard: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    padding: 16,
    gap: 8,
    borderWidth: 1,
    borderColor: colors.border,
  },
  statusTitle: {
    color: colors.success,
    fontSize: 17,
    fontWeight: '800',
  },
  statusLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
  },
  statusLabel: {
    color: colors.textMuted,
    fontSize: 15,
  },
  statusValue: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
    flexShrink: 1,
    textAlign: 'right',
  },
});
