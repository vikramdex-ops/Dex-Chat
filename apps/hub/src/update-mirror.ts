// Keeps a verified copy of the newest Dexterity Connect builds on the hub, so office PCs and
// phones can update over the LAN even when they have no internet. Whenever the hub can reach
// the public release feed it downloads new builds once, checks their SHA-512, and serves them.
//
// Only a feed signed with a trusted key is mirrored (packages/core/src/feed.ts), and it is served
// with its signature, so the apps check it themselves and need not trust the hub. A copy stored by a
// hub from before signatures has none: it counts as no copy at all, and is made again.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { compareVersions, downloadVerified, feedUrl, fetchFeed, parseFeed, RELEASE_HOSTS } from '@dex/core/updates';
import type { Channel, Platform, UpdateFeed } from '@dex/core/updates';
import { sendFile } from './send-file.ts';

export interface MirrorOptions {
  dir: string;
  feedUrls?: Partial<Record<Channel, string>>;
  platforms?: Platform[];
  intervalMs?: number;
  firstCheckDelayMs?: number;
  /** Tests only: allow a plain-http feed. */
  allowHttp?: boolean;
  /** Tests only: the keys to trust in place of the built-in ones. */
  trustedKeys?: readonly string[];
  log?: (level: 'info' | 'warn' | 'error' | 'debug', msg: string, extra?: Record<string, unknown>) => void;
}

export interface MirrorStatus {
  lastCheck: number | null;
  lastError: string | null;
  checking: boolean;
  channels: Partial<Record<Channel, { version: string; mirroredAt: number }>>;
}

const CHANNELS: Channel[] = ['stable', 'beta'];
/**
 * A build's file: a name that begins with a letter, digit or _, so never "..", which is the folder above,
 * and ends with one (Windows drops dots at the end), but not a download that is still running (.part).
 */
const FILE_RE = /^\/updates\/files\/(\d+(?:\.\d+){1,3})\/(?!.*\.part$)(\w(?:[\w.\-]*\w)?)$/i;

export class UpdateMirror {
  private readonly dir: string;
  private readonly feedUrls: Record<Channel, string>;
  private readonly platforms: Platform[];
  private readonly intervalMs: number;
  private readonly firstDelay: number;
  private readonly allowHttp: boolean;
  private readonly trustedKeys: readonly string[] | undefined;
  /** The stored manifests as last read and checked: they are asked for far more often than they change. */
  private readonly read = new Map<Channel, { text: string; feed: UpdateFeed | null }>();
  private readonly log: NonNullable<MirrorOptions['log']>;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  readonly status: MirrorStatus = { lastCheck: null, lastError: null, checking: false, channels: {} };

  constructor(opts: MirrorOptions) {
    this.dir = opts.dir;
    this.feedUrls = { stable: opts.feedUrls?.stable ?? feedUrl('stable'), beta: opts.feedUrls?.beta ?? feedUrl('beta') };
    this.platforms = opts.platforms ?? ['win-x64', 'mac-arm64', 'mac-x64', 'android'];
    this.intervalMs = opts.intervalMs ?? 6 * 3600 * 1000;
    this.firstDelay = opts.firstCheckDelayMs ?? 30_000;
    this.allowHttp = opts.allowHttp === true;
    this.trustedKeys = opts.trustedKeys;
    this.log = opts.log ?? (() => {});
    for (const ch of CHANNELS) {
      const feed = this.readManifest(ch);
      if (feed) this.status.channels[ch] = { version: feed.version, mirroredAt: fs.statSync(this.manifestPath(ch)).mtimeMs };
    }
  }

  start(): void {
    const tick = () => { void this.refresh(); };
    this.timer = setTimeout(function loop(this: UpdateMirror) {
      tick();
      this.timer = setTimeout(loop.bind(this), this.intervalMs);
    }.bind(this), this.firstDelay);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private manifestPath(ch: Channel): string { return path.join(this.dir, `${ch}.json`); }
  private filesDir(version: string): string { return path.join(this.dir, 'files', version); }

  /** The stored copy of a channel's feed; null when there is none signed with a trusted key. */
  readManifest(ch: Channel): UpdateFeed | null {
    try {
      const text = fs.readFileSync(this.manifestPath(ch), 'utf8');
      const last = this.read.get(ch);
      if (last?.text === text) return last.feed;
      const feed = parseFeed(JSON.parse(text), { allowHttp: this.allowHttp, trustedKeys: this.trustedKeys });
      this.read.set(ch, { text, feed });
      return feed;
    } catch { return null; }
  }

  /** Check the public feed and mirror anything new. Concurrent calls share one run. */
  refresh(): Promise<void> {
    if (this.running) return this.running;
    this.running = this.doRefresh().finally(() => { this.running = null; });
    return this.running;
  }

  private async doRefresh(): Promise<void> {
    this.status.checking = true;
    this.status.lastError = null;
    try {
      for (const ch of CHANNELS) {
        let feed: UpdateFeed | null;
        try {
          feed = await fetchFeed(this.feedUrls[ch], { timeoutMs: 15000, allowHttp: this.allowHttp, trustedKeys: this.trustedKeys });
        } catch (err) {
          const msg = (err as Error).message;
          // 404 just means nothing has been published on this channel yet
          if (!/HTTP 404/.test(msg)) throw err;
          continue;
        }
        // a feed counts for the channel it was signed for only
        if (!feed || feed.channel !== ch) {
          this.log('warn', 'the release feed is not signed with a key this hub trusts; not mirrored', { channel: ch });
          continue;
        }
        const current = this.readManifest(ch);
        // an older feed, though genuine, is someone putting an old one back (or a copy that is behind): what is here stays
        if (current && compareVersions(feed.version, current.version) < 0) {
          this.log('warn', 'the release feed is older than what this hub has; kept what it has', { channel: ch, version: feed.version, has: current.version });
          continue;
        }
        // the same version signed again: the macOS installers are added to a release later
        if (current && current.version === feed.version && current.signature === feed.signature) continue;
        this.log('info', 'mirroring update', { channel: ch, version: feed.version });
        for (const asset of feed.assets.filter((a) => this.platforms.includes(a.platform))) {
          // the address in a feed is not signed, so it may only name the places releases are kept
          await downloadVerified(asset.url, path.join(this.filesDir(feed.version), asset.file), asset, { timeoutMs: 60000, ...(this.allowHttp ? {} : { hosts: RELEASE_HOSTS }) });
        }
        const tmp = `${this.manifestPath(ch)}.tmp`;
        await fsp.mkdir(this.dir, { recursive: true });
        await fsp.writeFile(tmp, JSON.stringify(feed, null, 2));
        await fsp.rename(tmp, this.manifestPath(ch));
        this.status.channels[ch] = { version: feed.version, mirroredAt: Date.now() };
        this.log('info', 'update mirrored', { channel: ch, version: feed.version });
      }
      await this.prune();
    } catch (err) {
      this.status.lastError = (err as Error).message;
      this.log('debug', 'update mirror could not refresh', { error: this.status.lastError });
    } finally {
      this.status.checking = false;
      this.status.lastCheck = Date.now();
    }
  }

  /** Delete builds no channel points at any more. */
  private async prune(): Promise<void> {
    const keep = new Set(CHANNELS.map((c) => this.readManifest(c)?.version).filter(Boolean));
    const root = path.join(this.dir, 'files');
    if (!fs.existsSync(root)) return;
    for (const v of await fsp.readdir(root)) {
      if (!keep.has(v)) await fsp.rm(path.join(root, v), { recursive: true, force: true });
    }
  }

  /**
   * The channel feed as served by the hub: the builds it holds are offered from the hub itself. The
   * others (such as the hub's own setup) stay in the list with their own address: the list is signed as a whole.
   */
  localFeed(ch: Channel): UpdateFeed | null {
    const feed = this.readManifest(ch);
    if (!feed) return null;
    return {
      ...feed,
      assets: feed.assets.map((a) => (fs.existsSync(path.join(this.filesDir(feed.version), a.file)) ? { ...a, url: `/updates/files/${feed.version}/${a.file}` } : a)),
    };
  }

  /** Handles /updates/* requests. Returns false when the URL is not an update URL. */
  handle(req: IncomingMessage, res: ServerResponse): boolean {
    const url = (req.url ?? '').split('?')[0];
    if (!url.startsWith('/updates/')) return false;
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') { send(405, { error: 'method not allowed' }); return true; }

    const feedMatch = url.match(/^\/updates\/(stable|beta)\.json$/);
    if (feedMatch) {
      const feed = this.localFeed(feedMatch[1] as Channel);
      if (!feed) send(404, { error: 'no build mirrored for this channel yet' });
      else send(200, feed);
      return true;
    }

    const m = url.match(FILE_RE);
    if (!m) { send(404, { error: 'not found' }); return true; }
    void sendFile(req, res, path.join(this.filesDir(m[1]), m[2]), { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' }, log: this.log });
    return true;
  }
}
