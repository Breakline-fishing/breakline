// Everything saved on the iPad, in IndexedDB.
import type { BreakCollection } from './breaks';
import type { Ocean } from './ocean';
import type { Satellite } from './satellite';
import type { Grid } from './sst';

export interface Trip {
  /** 2 = real temperature values. Older downloads held colour pictures and must be replaced. */
  format: 2;
  downloadedAt: number;
  bytes: number;
  /** Newest first. */
  days: { date: string; grid: Grid; breaks?: BreakCollection; breaksVersion?: number }[];
  /** Missing if the satellite download failed, or in downloads saved before it was added. */
  satellite?: Satellite;
  /** Sea height, currents and chlorophyll. */
  ocean?: Ocean;
}
export type TrackPoint = [lon: number, lat: number, time: number];

const open = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('breakline', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

async function run<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction('kv', mode);
    const req = op(tx.objectStore('kv'));
    tx.oncomplete = () => (db.close(), resolve(req.result as T));
    tx.onerror = tx.onabort = () => (db.close(), reject(tx.error));
  });
}

export const get = <T>(key: string) => run<T | undefined>('readonly', (s) => s.get(key));
export const keys = async (prefix: string) =>
  (await run<IDBValidKey[]>('readonly', (s) => s.getAllKeys())).map(String).filter((k) => k.startsWith(prefix));
export const put = (key: string, value: unknown) => run<void>('readwrite', (s) => s.put(value, key));
