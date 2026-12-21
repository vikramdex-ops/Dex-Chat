// Update feed format, validation and version choice. Pure: runs in Node, Electron and the
// Android WebView alike. Downloading lives in updates.ts (Node) and the Android native layer.
//
// Trust: a feed counts only when it carries a signature made with one of UPDATE_KEYS. The signature
// covers everything that decides what is installed and how (feedPayload); a build is then held to
// the size and SHA-512 the feed gives. So it does not matter where a feed or a build came from: not
// GitHub, not the office hub, not a network in between can put another program in a release's place.
// parseFeed() makes the check, and nothing else turns JSON into an UpdateFeed. There is no way to
// turn it off: tests pass keys of their own. The private key is on the release PC only
// (docs/RELEASING.md, which also says how to change it and what to do when it is lost).
import { ed25519 } from '@noble/curves/ed25519.js';

export type Channel = 'stable' | 'beta';
export type Platform = 'win-x64' | 'mac-arm64' | 'mac-x64' | 'android' | 'hub-win-x64';

export const PUBLIC_REPO = 'dexterity-admin/dexterity-connect';
export const FEED_BRANCH = 'update-feed';
export const feedUrl = (channel: Channel) => `https://raw.githubusercontent.com/${PUBLIC_REPO}/${FEED_BRANCH}/${channel}.json`;
/**
 * The same feed through a second CDN (jsDelivr serves files of a public branch), for networks where
 * raw.githubusercontent.com is blocked or unreliable (some Indian mobile networks). jsDelivr keeps a
 * branch's files for up to 12 hours, so this copy can lag behind a release; it is only a fallback,
 * and the newest version found anywhere wins.
 */
export const mirrorFeedUrl = (channel: Channel) => `https://cdn.jsdelivr.net/gh/${PUBLIC_REPO}@${FEED_BRANCH}/${channel}.json`;
/** Where people can always download the newest version by hand (opened in the browser). */
export const DOWNLOAD_PAGE = 'https://dexterity-admin.github.io/dexterity-connect/#download';

/**
 * The public keys a feed may be signed with: Ed25519, 32 bytes in base64. More than one only while
 * changing keys. Made by scripts/release/make-update-key.mjs.
 */
export const UPDATE_KEYS: readonly string[] = ['m8wGfkPCxsBbN+3pPCUDrAGEE+t6jpJ1z0EF7enYZ9o='];

export interface UpdateAsset {
  platform: Platform;
  file: string;
  /** Where to get it. Not signed (the hub's mirror puts its own address here): nothing may rely on it beyond fetching bytes that the hash then settles. */
  url: string;
  size: number;
  /** base64 SHA-512 of the file */
  sha512: string;
}

export interface UpdateFeed {
  schema: 1;
  channel: Channel;
  version: string;
  releasedAt: string;
  notes: string;
  /** Install as soon as possible and do not offer "later". */
  mandatory?: boolean;
  /** Installs older than this must update before continuing. */
  minVersion?: string;
  assets: UpdateAsset[];
  /** Ed25519 over feedPayload(), in base64. Apps from before it ignore it. */
  signature: string;
}
export type UnsignedFeed = Omit<UpdateFeed, 'signature'>;

export interface FeedOptions {
  /** Tests only: accept plain-http asset links in a feed. */
  allowHttp?: boolean;
  /** Tests only: the keys to trust in place of UPDATE_KEYS. */
  trustedKeys?: readonly string[];
}

const VERSION_RE = /^\d+(\.\d+){1,3}$/;
/** 64 bytes in base64: a SHA-512 digest, or a signature. A pattern rather than Buffer: this file also runs in the phone's WebView, which has no Buffer. */
const BYTES64_RE = /^[A-Za-z0-9+/]{86}==$/;
/** A file name that is only a name: never "..", a folder or a hidden file. */
const FILE_RE = /^\w[\w.\-]*$/;
/** Longest notes a feed may carry. */
export const MAX_FEED_NOTES = 20_000;

/**
 * What the signature covers, as bytes: a line that says what this is (so a signature made for
 * anything else never fits), then every field that decides what is installed, in a fixed order.
 * Not covered: asset URLs (see UpdateAsset) and fields this list does not know; a new field that
 * matters needs a new version of this format beside this one, for the apps already installed.
 */
export function feedPayload(f: UnsignedFeed): Uint8Array {
  return new TextEncoder().encode(`dexterity-connect/update-feed/v1\n${JSON.stringify([
    f.channel, f.version, f.releasedAt, f.notes, f.mandatory === true, f.minVersion ?? null,
    f.assets.map((a) => [a.platform, a.file, a.size, a.sha512]),
  ])}`);
}

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

function signatureOk(feed: UpdateFeed, keys: readonly string[]): boolean {
  const payload = feedPayload(feed);
  return keys.some((k) => {
    try { return ed25519.verify(bytes(feed.signature), payload, bytes(k), { zip215: false }); } catch { return false; }
  });
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * Strict validation: a feed comes from the network, so nothing is trusted until checked. Null for
 * anything that is not a whole, well-formed feed signed with a trusted key. What it returns is
 * exactly what was signed, so it can be written down and checked again later.
 */
export function parseFeed(value: unknown, opts: FeedOptions = {}): UpdateFeed | null {
  if (!value || typeof value !== 'object') return null;
  const f = value as Record<string, unknown>;
  if (f.schema !== 1 || (f.channel !== 'stable' && f.channel !== 'beta')) return null;
  if (typeof f.version !== 'string' || !VERSION_RE.test(f.version)) return null;
  if (typeof f.releasedAt !== 'string' || typeof f.notes !== 'string' || f.notes.length > MAX_FEED_NOTES) return null;
  if (f.mandatory !== undefined && typeof f.mandatory !== 'boolean') return null;
  if (f.minVersion !== undefined && (typeof f.minVersion !== 'string' || !VERSION_RE.test(f.minVersion))) return null;
  if (typeof f.signature !== 'string' || !BYTES64_RE.test(f.signature)) return null;
  if (!Array.isArray(f.assets)) return null;
  const assets: UpdateAsset[] = [];
  for (const a of f.assets as Array<Record<string, unknown>>) {
    // a platform this version does not know is kept (it is signed for too, and no one here asks for it)
    if (!a || typeof a.platform !== 'string' || !/^[a-z0-9-]{1,40}$/.test(a.platform)) return null;
    if (typeof a.file !== 'string' || !FILE_RE.test(a.file)) return null;
    if (typeof a.url !== 'string' || !(opts.allowHttp ? /^(https?:\/\/|\/)/ : /^(https:\/\/|\/)/).test(a.url)) return null;
    if (!Number.isSafeInteger(a.size) || (a.size as number) <= 0) return null;
    if (typeof a.sha512 !== 'string' || !BYTES64_RE.test(a.sha512)) return null;
    assets.push({ platform: a.platform as Platform, file: a.file, url: a.url, size: a.size as number, sha512: a.sha512 });
  }
  const feed: UpdateFeed = {
    schema: 1,
    channel: f.channel,
    version: f.version,
    releasedAt: f.releasedAt,
    notes: f.notes,
    mandatory: f.mandatory === true,
    minVersion: f.minVersion as string | undefined,
    assets,
    signature: f.signature,
  };
  return signatureOk(feed, opts.trustedKeys ?? UPDATE_KEYS) ? feed : null;
}

export interface UpdateChoice {
  feed: UpdateFeed;
  asset: UpdateAsset;
  mandatory: boolean;
}

/**
 * Pick the newest build for this platform that is newer than what is installed. Beta users
 * consider both feeds, so a stable release newer than the last beta still reaches them.
 */
export function chooseUpdate(current: string, feeds: Array<UpdateFeed | null>, platform: Platform): UpdateChoice | null {
  let best: UpdateChoice | null = null;
  for (const feed of feeds) {
    if (!feed) continue;
    const asset = feed.assets.find((a) => a.platform === platform);
    if (!asset || compareVersions(feed.version, current) <= 0) continue;
    if (!best || compareVersions(feed.version, best.feed.version) > 0) {
      const mandatory = !!feed.mandatory || (!!feed.minVersion && compareVersions(current, feed.minVersion) < 0);
      best = { feed, asset, mandatory };
    }
  }
  return best;
}
