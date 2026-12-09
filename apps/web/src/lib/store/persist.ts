// Browser-only IndexedDB persistence for the sql.js ledger bytes
// (zero dependencies). The whole DB is exported after each write by
// LedgerStore and stored here; on boot it is imported back. Swapping
// to an OPFS-backed engine later changes this file + the store impl,
// not the UI.

const DB_NAME = 'tamwin-store';
const STORE_NAME = 'kv';
const DB_BYTES_KEY = 'db-bytes';
const DEVICE_ID_KEY = 'device-id';

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(
      new Error('IndexedDB is not available in this browser/context'),
    );
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Failed to open IndexedDB'));
  });
}

async function getKey<T>(key: string): Promise<T | null> {
  const db = await openDb();
  try {
    return await new Promise<T | null>((resolve, reject) => {
      const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(key);
      request.onsuccess = () => resolve((request.result as T | undefined) ?? null);
      request.onerror = () =>
        reject(request.error ?? new Error(`Failed to read ${key} from IndexedDB`));
    });
  } finally {
    db.close();
  }
}

async function setKey(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error(`Failed to write ${key} to IndexedDB`));
      tx.onabort = () => reject(tx.error ?? new Error(`Write of ${key} aborted`));
    });
  } finally {
    db.close();
  }
}

export async function loadDbBytes(): Promise<Uint8Array | null> {
  const value = await getKey<unknown>(DB_BYTES_KEY);
  if (value == null) return null;
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (Array.isArray(value)) return Uint8Array.from(value as number[]);
  return null;
}

export async function saveDbBytes(bytes: Uint8Array): Promise<void> {
  await setKey(DB_BYTES_KEY, bytes);
}

export async function loadDeviceId(): Promise<string | null> {
  const value = await getKey<unknown>(DEVICE_ID_KEY);
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export async function saveDeviceId(id: string): Promise<void> {
  await setKey(DEVICE_ID_KEY, id);
}
