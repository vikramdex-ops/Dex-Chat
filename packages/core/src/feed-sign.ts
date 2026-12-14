// Signing the update feed: the release PC's half of feed.ts, which checks what is signed here.
// Used by scripts/release (with the real key, which never leaves that PC; docs/RELEASING.md) and by
// tests (with a key of their own, which they tell the code under test to trust).
import crypto from 'node:crypto';
import { feedPayload } from './feed.ts';
import type { UnsignedFeed, UpdateFeed } from './feed.ts';

/** The public key as feed.ts lists it: the 32 bytes in base64. */
const publicOf = (key: crypto.KeyObject): string => Buffer.from(String(key.export({ format: 'jwk' }).x), 'base64url').toString('base64');

/** The private key file's content (PKCS #8, PEM). Errors never quote it. */
function readKey(pem: string): crypto.KeyObject {
  let key: crypto.KeyObject;
  try { key = crypto.createPrivateKey(pem); } catch { throw new Error('the update signing key cannot be read: it is not a private key file'); }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the update signing key is not an Ed25519 key');
  return key;
}

export function newUpdateKey(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { publicKey: publicOf(publicKey), privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
}

export const publicKeyOf = (privateKey: string): string => publicOf(crypto.createPublicKey(readKey(privateKey)));

export function signFeed(feed: UnsignedFeed, privateKey: string): UpdateFeed {
  return { ...feed, signature: crypto.sign(null, feedPayload(feed), readKey(privateKey)).toString('base64') };
}
