import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Button } from './Button';
import { TextField } from './TextField';
import { hasTmdbKey, setTmdbApiKey, validateTmdbKey } from '@/services/metadata/tmdb';
import { colors } from '@/theme';

/**
 * Clé API TMDB (optionnelle) : synopsis FR, notes, casting avec photos,
 * bandes-annonces, biographies et filmographies. Vérifiée avant d'être
 * enregistrée dans SecureStore.
 */
export function TmdbKeySection() {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    void hasTmdbKey().then(setConfigured);
  }, []);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      if (!(await validateTmdbKey(value))) {
        setMessage({ text: 'Clé refusée par TMDB. Vérifiez-la (clé API v3 ou jeton de lecture v4).', ok: false });
        return;
      }
      await setTmdbApiKey(value);
      setValue('');
      setConfigured(true);
      setMessage({ text: 'Clé TMDB enregistrée.', ok: true });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : 'TMDB injoignable.', ok: false });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    await setTmdbApiKey(null);
    setConfigured(false);
    setMessage({ text: 'Clé TMDB supprimée.', ok: true });
  };

  return (
    <View style={styles.root}>
      <Text style={styles.section}>Enrichissement TMDB</Text>
      <Text style={styles.help}>
        {configured
          ? '✓ Une clé TMDB est configurée (partagée par tous les profils de cet appareil).'
          : 'Optionnel : une clé gratuite (themoviedb.org › Paramètres › API) ajoute synopsis en français, notes, casting avec photos, bandes-annonces et filmographies.'}
      </Text>
      <TextField
        label={configured ? 'Remplacer la clé API TMDB' : 'Clé API TMDB'}
        value={value}
        onChangeText={setValue}
        autoCapitalize="none"
        secureTextEntry
        placeholder="Clé API v3 ou jeton de lecture v4"
      />
      {message ? <Text style={[styles.help, { color: message.ok ? colors.success : colors.danger }]}>{message.text}</Text> : null}
      <View style={styles.row}>
        <Button label="Vérifier et enregistrer" onPress={() => void save()} loading={busy} disabled={!value.trim()} />
        {configured ? <Button label="Supprimer la clé" variant="ghost" onPress={() => void remove()} /> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 10,
  },
  section: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
    marginTop: 8,
  },
  help: {
    color: colors.textMuted,
    fontSize: 14,
    lineHeight: 20,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
});
