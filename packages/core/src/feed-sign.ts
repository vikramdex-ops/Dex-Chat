// Signing the update feed: the release PC's half of feed.ts, which checks what is signed here.
// Used by scripts/release (with the real key, which never leaves that PC; docs/RELEASING.md) and by
// tests (with a key of their own, which they tell the code under test to trust).
import crypto from 'node:crypto';
import { feedPayload } from './feed.ts';
import type { UnsignedFeed, UpdateFeed } from './feed.ts';

/** The public key as feed.ts lists it: the 32 bytes in base64. */
const publicOf = (key: crypto.KeyObject): string => Buffer.from(String(key.export({ format: 'jwk' }).x), 'base64url').toString('base64');

/** Does the key file need its passphrase? */
export const keyIsLocked = (pem: string): boolean => pem.trimStart().startsWith('-----BEGIN ENCRYPTED PRIVATE KEY-----');

/**
 * What opens the file, made from what is typed. The file format's own step from passphrase to key takes a
 * moment too short to slow down someone guessing with a copy of the file; this one takes 128 MB and a good
 * part of a second for each guess. The salt is fixed: there is one such key.
 */
const opener = (passphrase: string): string =>
  crypto.scryptSync(passphrase.normalize('NFC'), 'dexterity-connect update signing key', 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 2 ** 28 }).toString('base64');

/** The private key file's content (PKCS #8, PEM). Errors never quote it. */
function readKey(pem: string, passphrase?: string): crypto.KeyObject {
  let key: crypto.KeyObject;
  if (keyIsLocked(pem) && !passphrase) throw new Error('the update signing key has a passphrase, and none was given');
  try { key = crypto.createPrivateKey({ key: pem, format: 'pem', ...(passphrase ? { passphrase: opener(passphrase) } : {}) }); } catch {
    throw new Error(keyIsLocked(pem) ? 'the update signing key could not be opened: the passphrase is not right' : 'the update signing key cannot be read: it is not a private key file');
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the update signing key is not an Ed25519 key');
  return key;
}

export function newUpdateKey(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { publicKey: publicOf(publicKey), privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
}

export const publicKeyOf = (privateKey: string, passphrase?: string): string => publicOf(crypto.createPublicKey(readKey(privateKey, passphrase)));

/** The same key, readable only with the passphrase from now on (an encrypted PKCS #8 file, opened with opener() of it). */
export const lockKey = (privateKey: string, passphrase: string): string =>
  readKey(privateKey).export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: opener(passphrase) }).toString();

export function signFeed(feed: UnsignedFeed, privateKey: string, passphrase?: string): UpdateFeed {
  return { ...feed, signature: crypto.sign(null, feedPayload(feed), readKey(privateKey, passphrase)).toString('base64') };
}
