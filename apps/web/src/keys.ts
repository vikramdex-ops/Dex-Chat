// Keys the iPhone web app keeps beside its device keys, in the same IndexedDB store (store.ts).
// No browser import here, so the rules can be tested in Node with a stand-in store.

export interface KeyStore {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
}

const SEARCH_SCOPE = /^[A-Za-z0-9_.:-]{1,128}$/;
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
let searchQueue: Promise<unknown> = Promise.resolve();

/** The store entry for an office's search key: a hash of the scope, so the office's ids are not in the key's name. */
export async function searchKeyName(scope: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope)));
  return `search-${Array.from(d.subarray(0, 16), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The key (base64, 256 bits) that encrypts an office's on-device search index of end-to-end
 * encrypted Direct messages, kept like the device keys. Null where the browser's storage cannot be
 * used now (private browsing, storage refused): the index then stays in memory for this run.
 * Calls are taken one at a time, so two at once get the same key.
 */
export function searchIndexKey(store: KeyStore, scope: string, random: () => Uint8Array): Promise<string | null> {
  const run = searchQueue.then(async () => {
    if (!SEARCH_SCOPE.test(scope)) return null;
    const key = await searchKeyName(scope);
    try {
      const value = await store.get<unknown>(key);
      if (typeof value === 'string' && value) return value;
      const fresh = b64(random());
      await store.set(key, fresh);
      return (await store.get<unknown>(key)) === fresh ? fresh : null;
    } catch {
      return null;
    }
  });
  searchQueue = run.catch(() => null);
  return run;
}

/** Forget an office's search key (sign-out, or the device removed); its index can no longer be read. */
export function dropSearchIndexKey(store: KeyStore, scope: string): Promise<void> {
  const run = searchQueue.then(async () => {
    if (SEARCH_SCOPE.test(scope)) await store.del(await searchKeyName(scope)).catch(() => {});
  });
  searchQueue = run.catch(() => null);
  return run;
}
