import AsyncStorage from '@react-native-async-storage/async-storage';

export async function readJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw == null ? fallback : (JSON.parse(raw) as T);
  } catch (error) {
    console.warn(`[storage] lecture impossible de "${key}"`, error);
    return fallback;
  }
}

// --- Notification des écritures (synchronisation en arrière-plan) -------------------

type WriteListener = (key: string) => void;
const writeListeners = new Set<WriteListener>();

/** Appelé après chaque écriture / suppression d'une clé JSON. */
export function onStorageWrite(listener: WriteListener): () => void {
  writeListeners.add(listener);
  return () => {
    writeListeners.delete(listener);
  };
}

function notifyWrite(key: string) {
  writeListeners.forEach((l) => {
    try {
      l(key);
    } catch (error) {
      console.warn('[storage] écouteur en échec', error);
    }
  });
}

export async function writeJson<T>(key: string, value: T): Promise<void> {
  await AsyncStorage.setItem(key, JSON.stringify(value));
  notifyWrite(key);
}

export async function removeKeys(keys: string[]): Promise<void> {
  if (keys.length > 0) await AsyncStorage.multiRemove(keys);
  keys.forEach(notifyWrite);
}

// Sérialise les lecture-modification-écriture par clé pour éviter les écrasements
// (ex. deux favoris ajoutés très vite).
const queues = new Map<string, Promise<unknown>>();

export function updateJson<T>(
  key: string,
  fallback: T,
  updater: (current: T) => T,
): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      const updated = updater(await readJson(key, fallback));
      await writeJson(key, updated);
      return updated;
    });
  queues.set(key, next);
  void next.finally(() => {
    if (queues.get(key) === next) queues.delete(key);
  });
  return next;
}
