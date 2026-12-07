// The phone's device keys (its identity and its end-to-end encryption key), kept wrapped by an
// AES key that lives in the Android Keystore and never leaves it (DexNative.secureGet/secureSet).
// Older versions kept them as plain JSON in the app's preferences; they are moved on first start.
// No Capacitor import here, so the rules can be tested in Node with a stand-in plugin.

export interface SecureStore {
  secureGet(o: { key: string }): Promise<{ value: string | null }>;
  secureSet(o: { key: string; value: string }): Promise<void>;
}

export interface PlainStore {
  get(o: { key: string }): Promise<{ value: string | null }>;
  set(o: { key: string; value: string }): Promise<void>;
  remove(o: { key: string }): Promise<void>;
}

/**
 * The plugin rejects with code "unreadable" when a stored value cannot be unwrapped any more
 * (the Keystore key was wiped, e.g. by a phone restore): the value is gone for good. Any other
 * error means the Keystore is not usable right now.
 */
const unreadable = (e: unknown) => (e as { code?: string })?.code === 'unreadable';

export async function loadSecret<T>(o: {
  key: string;
  valid: (v: unknown) => v is T;
  create: () => T;
  secure: SecureStore;
  plain: PlainStore;
  log?: (msg: string) => void;
}): Promise<T> {
  const parse = (text: string | null): T | null => {
    if (!text) return null;
    try { const v = JSON.parse(text) as unknown; return o.valid(v) ? v : null; } catch { return null; }
  };
  const legacy = async () => parse((await o.plain.get({ key: o.key })).value);

  let stored: string | null = null;
  let usable = true;
  try {
    stored = (await o.secure.secureGet({ key: o.key })).value;
  } catch (e) {
    if (!unreadable(e)) usable = false;
    o.log?.(unreadable(e) ? `${o.key}: the wrapped key can no longer be opened` : `${o.key}: the Android Keystore is unavailable`);
  }
  const current = parse(stored);
  if (current) {
    // a copy left behind by an interrupted move
    if ((await o.plain.get({ key: o.key })).value !== null) await o.plain.remove({ key: o.key });
    return current;
  }

  const old = await legacy();
  if (!usable) {
    // never replace a key because the Keystore is briefly unavailable: use the old copy, or make
    // one that is moved into the Keystore on a later start
    if (old) return old;
    const fresh = o.create();
    await o.plain.set({ key: o.key, value: JSON.stringify(fresh) });
    return fresh;
  }
  const value = old ?? o.create();
  const text = JSON.stringify(value);
  try {
    await o.secure.secureSet({ key: o.key, value: text });
    // only remove the readable copy once the wrapped one reads back the same
    if ((await o.secure.secureGet({ key: o.key })).value === text) {
      if (old) await o.plain.remove({ key: o.key });
      return value;
    }
    o.log?.(`${o.key}: the wrapped copy did not read back; keeping the old one`);
  } catch {
    o.log?.(`${o.key}: could not wrap the key in the Android Keystore`);
  }
  if (!old) await o.plain.set({ key: o.key, value: text });
  return value;
}

const SEARCH_SCOPE = /^[A-Za-z0-9_.:-]{1,128}$/;
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
let searchQueue: Promise<unknown> = Promise.resolve();

/** The Keystore entry for an office's search key: names there are short, lower-case letters, digits and dashes. */
export async function searchKeyName(scope: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope)));
  return `search-${Array.from(d.subarray(0, 16), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The key (base64, 256 bits) that encrypts an office's on-device search index of end-to-end
 * encrypted Direct messages, wrapped in the Keystore like the device keys. Null where the Keystore
 * cannot be used now: the index then stays in memory for this run (never on disk unencrypted).
 * A key the Keystore can no longer open is replaced; the index sealed with it starts again.
 */
export function searchIndexKey(secure: SecureStore, scope: string, random: () => Uint8Array): Promise<string | null> {
  const run = searchQueue.then(async () => {
    if (!SEARCH_SCOPE.test(scope)) return null;
    const key = await searchKeyName(scope);
    try {
      const { value } = await secure.secureGet({ key });
      if (value) return value;
    } catch (e) {
      if (!unreadable(e)) return null;
    }
    const fresh = b64(random());
    try {
      await secure.secureSet({ key, value: fresh });
      return (await secure.secureGet({ key })).value === fresh ? fresh : null;
    } catch {
      return null;
    }
  });
  searchQueue = run.catch(() => null);
  return run;
}

/** Forget an office's search key (sign-out, or the device removed); its index can no longer be read. */
export function dropSearchIndexKey(secure: SecureStore, scope: string): Promise<void> {
  const run = searchQueue.then(async () => {
    if (SEARCH_SCOPE.test(scope)) await secure.secureSet({ key: await searchKeyName(scope), value: '' }).catch(() => {});
  });
  searchQueue = run.catch(() => null);
  return run;
}
