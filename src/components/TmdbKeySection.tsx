import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Button } from './Button';
import { TextField } from './TextField';
import { getTmdbKeySource, setTmdbApiKey, validateTmdbKey, type TmdbKeySource } from '@/services/metadata/tmdb';
import { colors } from '@/theme';

/**
 * Clé API TMDB : synopsis FR, notes, casting avec photos, bandes-annonces,
 * biographies et filmographies. Une clé intégrée est active par défaut ; une
 * clé personnalisée (vérifiée puis stockée dans SecureStore) la remplace.
 */
export function TmdbKeySection() {
  const [source, setSource] = useState<TmdbKeySource | null | undefined>(undefined);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    void getTmdbKeySource().then(setSource);
  }, []);

  const save = async () => {
    if (busy || !value.trim()) return;
    setBusy(true);
    setMessage(null);
    try {
      if (!(await validateTmdbKey(value))) {
        setMessage({ text: 'Clé refusée par TMDB. Vérifiez-la (clé API v3 ou jeton de lecture v4).', ok: false });
        return;
      }
      await setTmdbApiKey(value);
      setValue('');
      setSource('custom');
      setMessage({ text: 'Clé TMDB personnalisée enregistrée.', ok: true });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : 'TMDB injoignable.', ok: false });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    await setTmdbApiKey(null);
    setSource(await getTmdbKeySource());
    setMessage({ text: 'Clé personnalisée supprimée : la clé intégrée ICNTV est de nouveau utilisée.', ok: true });
  };

  return (
    <View style={styles.root}>
      <Text style={styles.section}>Enrichissement TMDB</Text>
      <Text style={styles.help}>
        {source === 'custom'
          ? '✓ Votre clé TMDB personnalisée est active (partagée par tous les profils de cet appareil).'
          : source === 'default'
            ? '✓ Clé TMDB ICNTV active par défaut : synopsis en français, notes, casting, bandes-annonces et tendances sans configuration. Vous pouvez saisir votre propre clé pour la remplacer.'
            : 'Aucune clé TMDB : saisissez une clé gratuite (themoviedb.org › Paramètres › API) pour activer synopsis, casting et tendances.'}
      </Text>
      <TextField
        label={source ? 'Clé API TMDB personnalisée (optionnelle)' : 'Clé API TMDB'}
        value={value}
        onChangeText={setValue}
        autoCapitalize="none"
        secureTextEntry
        placeholder="Clé API v3 ou jeton de lecture v4"
      />
      {message ? <Text style={[styles.help, { color: message.ok ? colors.success : colors.danger }]}>{message.text}</Text> : null}
      <View style={styles.row}>
        <Button label="Vérifier et enregistrer" onPress={() => void save()} loading={busy} disabled={!value.trim()} />
        {source === 'custom' ? (
          <Button label="Revenir à la clé par défaut" variant="ghost" onPress={() => void remove()} />
        ) : null}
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
