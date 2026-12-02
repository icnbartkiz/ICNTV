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

export async function writeJson<T>(key: string, value: T): Promise<void> {
  await AsyncStorage.setItem(key, JSON.stringify(value));
}

export async function removeKeys(keys: string[]): Promise<void> {
  if (keys.length > 0) await AsyncStorage.multiRemove(keys);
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
