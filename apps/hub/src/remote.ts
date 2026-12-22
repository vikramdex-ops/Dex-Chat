// The hub's side of the internet gateway. The hub keeps one outbound WebSocket to the gateway (no
// port is opened at the office). For each device that connects there, it answers the encrypted
// handshake with its certificate key, then replays the device's traffic into its own local
// endpoint, exactly as if the device were on the office network: sign-in, approval, messages,
// calls' signalling, everything. HTTP inside the channel is limited to files and updates.
//
// Guests joining a meeting from a browser (M2) are not devices: the gateway serves them a page
// and passes their JSON frames here as "guest" control frames on the same connection, which the
// hub hands to meet-guests.ts. They never reach the hub's local endpoint.
//
// Calendar feeds: a calendar app asks the gateway for /cal/<token>.ics; the gateway passes the
// token here as a "cal" control frame and returns the feed the hub answers with. The feed (meeting
// titles and times) is therefore readable by the gateway, unlike devices' traffic.
//
// Dexterity Meet: the meeting site's pages ask about a meeting (page.info, page.check) as "w"
// requests too; the hub tells the gateway the site's address ("site"), so old /m/ links and the
// gateway's own address lead there (docs/DEXTERITY-MEET.md).
//
// Dexterity VPN: a PC outside the office reaches the VPN's coordinator (`dexvpn coord`, a separate
// program on this PC) through the gateway's /vpn/<hub id>. Its frames are passed on unchanged and
// never logged. The coordinator is only ever looked for on this PC: nothing the gateway sends can
// choose another address.
import crypto, { X509Certificate } from 'node:crypto';
import net from 'node:net';
import https from 'node:https';
import WebSocket from 'ws';
import { CHUNK, F, concat, fromUtf8, hubAnswer, hubUrl, readU32, u32, utf8 } from '@dex/core/remote';
import type { Channel, HubIdentity } from '@dex/core/remote';

export interface RemoteStatus {
  url: string | null;
  connected: boolean;
  since: number | null;
  error: string | null;
  devices: number;
  /** The gateway enforces this hub's fingerprint (HUB_FINGERPRINT), rather than trusting the first hub. */
  pinned: boolean;
  /** PCs using Dexterity VPN through the gateway. */
  vpn: VpnStatus;
}

export interface VpnStatus {
  devices: number;
  /** The gateway has the VPN's route (one deployed before it existed does not). */
  route: boolean;
  /** Today's share of relayed packets is used up: direct connections and signing in go on. */
  relayFull: boolean;
  /** Why the last connection to the coordinator on this PC failed; null once one works. */
  error: string | null;
}

interface Options {
  hubId: string;
  certPem: string;
  keyPem: string;
  localPort: () => number;
  /** Header value that marks the hub's own loopback connections as coming through the gateway. */
  secret: string;
  log: (level: 'info' | 'warn' | 'error', msg: string, extra?: Record<string, unknown>) => void;
  onStatus: (s: RemoteStatus) => void;
  /** Browser guests on the gateway's meeting pages. */
  guests?: GuestSink;
  /** Packets the gateway may relay for the VPN in a day (default VPN_RELAY_PER_DAY). */
  vpnRelayPerDay?: number;
  /** The webinar pages' requests (registration, the survey): answered as { status, body }. */
  web?: (op: string, meetingId: string, ip: string, body: Record<string, unknown>) => { status: number; body: unknown };
  /** A calendar app fetching someone's private feed (/cal/<token>.ics on the gateway): answered as text. */
  calendar?: (token: string, ip: string) => { status: number; body: string; type: string };
}

/** Where guest frames go (meet-guests.ts). */
export interface GuestSink {
  /** kind 'w': a webinar attendee's watch page rather than a meeting guest. */
  open(gid: number, ip: string, meetingId: string, kind?: string): void;
  frame(gid: number, text: string): void;
  closed(gid: number): void;
  /** The gateway connection dropped: every guest is gone. */
  dropAll(): void;
}

/** What a device may fetch over HTTP through the gateway: files and update downloads, nothing else. */
const ALLOWED: Array<[string, RegExp]> = [
  ['POST', /^\/files(\?[^#]*)?$/],
  ['GET', /^\/files\/[0-9A-Z]{26}(\?[^#]*)?$/],
  ['HEAD', /^\/files\/[0-9A-Z]{26}(\?[^#]*)?$/],
  ['GET', /^\/updates(\/\w[\w.-]*)+$/],
];
const PASS_HEADERS = ['authorization', 'content-type', 'content-length', 'range', 'if-none-match'];
const MAX_STREAMS = 600;
const HIGH_WATER = 8 * 1024 * 1024;
/** The port `dexvpn coord` listens on. Plain ws:// is right here: it never leaves this PC. */
export const VPN_PORT = 47800;
/**
 * Cloudflare's free plan gives the whole gateway 100,000 requests a day and counts 20 WebSocket
 * messages as one, so about 2,000,000 messages; past that, everyone's access from outside stops
 * until midnight UTC. Relayed VPN packets (about 1.2 KB each) may use this many of them, about 0.7 GB.
 */
const VPN_RELAY_PER_DAY = 600_000;
/** Relayed VPN packets are dropped while this much waits to go out: Connect's own traffic comes first. */
const VPN_YIELD = 1024 * 1024;

export class RemoteGateway {
  private ws: WebSocket | null = null;
  private url: string | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private readonly streams = new Map<number, Stream>();
  private readonly identity: HubIdentity;
  status: RemoteStatus = { url: null, connected: false, since: null, error: null, devices: 0, pinned: false, vpn: { devices: 0, route: false, relayFull: false, error: null } };
  private readonly vpns = new Map<number, VpnStream>();
  private vpnAt: number | null = null;
  private relayed = { day: 0, n: 0 };
  readonly opts: Options;
  private siteUrl: string | null = null;

  /**
   * The office's meeting site (Dexterity Meet). The gateway sends old /m/ links there and serves
   * meeting pages only on that address; it is told again on every connection.
   */
  set site(url: string | null) {
    if (url === this.siteUrl) return;
    this.siteUrl = url;
    this.tellSite();
  }
  get site(): string | null { return this.siteUrl; }
  private tellSite(): void {
    if (this.ws?.readyState === WebSocket.OPEN && this.status.connected) this.ws.send(JSON.stringify({ t: 'site', url: this.siteUrl }));
  }

  /** The coordinator's port on this PC while Dexterity VPN may be used from outside, else null. The gateway is told on every connection. */
  set vpnPort(port: number | null) {
    if (port === this.vpnAt) return;
    this.vpnAt = port;
    if (!port) for (const [sid, v] of this.vpns) { this.closeStream(sid, 4403, 'Dexterity VPN was switched off for outside the office'); v.end(); }
    this.setVpn({ error: null });
    this.tellVpn();
  }
  private tellVpn(): void {
    if (this.ws?.readyState === WebSocket.OPEN && this.status.connected) this.ws.send(JSON.stringify({ t: 'vpn', on: this.vpnAt !== null }));
  }
  setVpn(p: Partial<VpnStatus>): void {
    this.setStatus({ vpn: { ...this.status.vpn, ...p, devices: this.vpns.size } });
  }

  constructor(opts: Options) {
    this.opts = opts;
    const x = new X509Certificate(opts.certPem);
    this.identity = {
      hubId: opts.hubId,
      certDer: new Uint8Array(x.raw),
      spkiDer: new Uint8Array(x.publicKey.export({ type: 'spki', format: 'der' })),
      sign: (d) => new Uint8Array(crypto.sign('sha256', d, opts.keyPem)),
    };
  }

  /** Connect to this gateway (an https:// address), or disconnect with null. */
  configure(url: string | null): void {
    if (url === this.url && (this.ws || this.retry)) return;
    this.stop();
    this.url = url;
    this.setStatus({ url, connected: false, since: null, error: null, devices: 0 });
    if (url) this.connect();
  }

  stop(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    const ws = this.ws;
    // tell the gateway to close every device's socket, then leave cleanly
    for (const [sid, st] of this.streams) { this.closeStream(sid, 4403, 'Access from outside the office was turned off'); st.end(); }
    this.streams.clear();
    for (const [sid, v] of this.vpns) { this.closeStream(sid, 4403, 'Access from outside the office was turned off'); v.end(); }
    this.opts.guests?.dropAll();
    this.ws = null;
    this.setVpn({ route: false });
    if (ws) {
      ws.removeAllListeners();
      ws.on('error', () => {});
      try { ws.close(1000, 'Hub left the gateway'); } catch { /* not open */ }
      setTimeout(() => ws.terminate(), 1000).unref?.();
    }
  }

  private setStatus(p: Partial<RemoteStatus>): void {
    this.status = { ...this.status, ...p, devices: this.streams.size };
    this.opts.onStatus(this.status);
  }

  private connect(): void {
    if (!this.url) return;
    const ws = new WebSocket(hubUrl(this.url, this.opts.hubId), { handshakeTimeout: 15_000, maxPayload: 2 * 1024 * 1024 });
    this.ws = ws;
    ws.on('open', () => {
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => { try { ws.ping(); } catch { /* closing */ } }, 30_000);
    });
    ws.on('message', (raw, isBinary) => {
      if (!isBinary) { this.control(ws, raw.toString()); return; }
      const buf = raw as Buffer;
      if (buf.length < 4) return;
      const sid = buf.readUInt32BE(0);
      const vpn = this.vpns.get(sid);
      if (vpn) { if (buf.length > 4) vpn.onFrame(buf[4] !== 0, buf.subarray(5)); return; }
      this.streams.get(sid)?.onFrame(new Uint8Array(buf.buffer, buf.byteOffset + 4, buf.length - 4));
    });
    const down = (reason: string) => {
      if (this.ws !== ws) return;
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = null;
      this.ws = null;
      for (const s of this.streams.values()) s.end();
      this.streams.clear();
      for (const v of this.vpns.values()) v.end();
      this.opts.guests?.dropAll();
      this.setVpn({ route: false });
      const delay = Math.min(60_000, 2000 * 2 ** Math.min(this.attempts++, 5));
      this.setStatus({ connected: false, since: null, error: reason });
      this.opts.log('warn', 'gateway disconnected', { reason, retryInMs: delay });
      this.retry = setTimeout(() => { this.retry = null; this.connect(); }, delay);
    };
    ws.on('close', (code, reason) => down(reason.toString() || `closed (${code})`));
    ws.on('error', (err) => down(err.message));
  }

  /** A guest's or a page's frame that a handler fails on is that frame's problem, not the hub's. */
  private control(ws: WebSocket, raw: string): void {
    try { this.onControl(ws, raw); } catch (err) { this.opts.log('warn', 'gateway frame failed', { error: (err as Error).message }); }
  }

  private onControl(ws: WebSocket, raw: string): void {
    let m: { t?: string; n?: string; s?: number; g?: number; m?: string; k?: string; r?: number; op?: string; b?: unknown; d?: string; ip?: string; country?: string | null; fp?: string; pinned?: boolean };
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'challenge' && typeof m.n === 'string') {
      const sig = crypto.sign('sha256', Buffer.from(`dexconnect-gw-hub-v1|${this.opts.hubId}|${m.n}`), this.opts.keyPem);
      ws.send(JSON.stringify({ t: 'auth', cert: Buffer.from(this.identity.certDer).toString('base64'), spki: Buffer.from(this.identity.spkiDer).toString('base64'), sig: sig.toString('base64') }));
    } else if (m.t === 'ready') {
      this.attempts = 0;
      this.setStatus({ connected: true, since: Date.now(), error: null, pinned: !!m.pinned });
      this.tellSite();
      this.tellVpn();
      this.opts.log('info', 'gateway connected', { url: this.url, pinned: !!m.pinned });
    } else if (m.t === 'open' && typeof m.s === 'number') {
      if (this.streams.size >= MAX_STREAMS) { ws.send(JSON.stringify({ t: 'close', s: m.s, code: 4429, reason: 'The hub is busy' })); return; }
      const ip = `${m.ip ?? 'unknown'}${m.country ? ` (${m.country})` : ''}`;
      this.streams.set(m.s, new Stream(this, m.s, ip));
      this.setStatus({});
    } else if (m.t === 'closed' && typeof m.s === 'number') {
      this.streams.get(m.s)?.end();
      this.vpns.get(m.s)?.end();
    } else if (m.t === 'vpn') {
      this.setVpn({ route: true });
    } else if (m.t === 'v-open' && typeof m.s === 'number') {
      if (!this.vpnAt) { this.closeStream(m.s, 4403, 'Dexterity VPN is not switched on for outside the office'); return; }
      if (this.vpns.size >= MAX_STREAMS) { this.closeStream(m.s, 4429, 'The hub is busy'); return; }
      this.vpns.set(m.s, new VpnStream(this, m.s, this.vpnAt, m.ip, m.country));
      this.setVpn({});
    } else if (m.t === 'g-open' && typeof m.g === 'number') {
      const g = this.opts.guests;
      if (!g) { this.closeGuest(m.g, 4404, 'Guests cannot join meetings on this hub.'); return; }
      g.open(m.g, `${m.ip ?? 'unknown'}${m.country ? ` (${m.country})` : ''}`, String(m.m ?? ''), m.k === 'w' ? 'w' : undefined);
    } else if (m.t === 'w' && typeof m.r === 'number' && typeof m.op === 'string') {
      // a webinar page's request (the gateway waits for the answer with this number)
      let res: { status: number; body: unknown };
      try {
        res = this.opts.web ? this.opts.web(m.op, String(m.m ?? ''), `${m.ip ?? 'unknown'}${m.country ? ` (${m.country})` : ''}`, (m.b && typeof m.b === 'object' ? m.b : {}) as Record<string, unknown>) : { status: 404, body: { error: 'Webinars are not available on this hub.' } };
      } catch { res = { status: 500, body: { error: 'That did not work. Try again.' } }; }
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'w-res', r: m.r, s: res.status, d: JSON.stringify(res.body) }));
    } else if (m.t === 'cal' && typeof m.r === 'number' && typeof m.k === 'string') {
      // a calendar feed through the gateway: Outlook or a phone cannot speak the devices' encrypted channel
      let res: { status: number; body: string; type: string };
      try {
        res = this.opts.calendar ? this.opts.calendar(m.k, `${m.ip ?? 'unknown'}${m.country ? ` (${m.country})` : ''}`) : { status: 404, body: 'Not found\n', type: 'text/plain; charset=utf-8' };
      } catch { res = { status: 500, body: 'The calendar could not be made. Try again later.\n', type: 'text/plain; charset=utf-8' }; }
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'w-res', r: m.r, s: res.status, d: res.body, ct: res.type }));
    } else if (m.t === 'g' && typeof m.g === 'number' && typeof m.d === 'string') {
      this.opts.guests?.frame(m.g, m.d);
    } else if (m.t === 'g-closed' && typeof m.g === 'number') {
      this.opts.guests?.closed(m.g);
    }
  }

  /** A frame to a browser guest (through the gateway). */
  sendGuest(gid: number, frame: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: 'g', g: gid, d: JSON.stringify(frame) }));
  }

  /** Close a browser guest's connection; code 4403 tells the gateway the passcode was wrong. */
  closeGuest(gid: number, code: number, reason: string): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: 'g-close', g: gid, code, reason: reason.slice(0, 120) }));
  }

  // ---------------------------------------------------------------- used by streams
  get hubIdentity(): HubIdentity { return this.identity; }
  sendRaw(sid: number, data: Uint8Array): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(concat(u32(sid), data));
  }
  closeStream(sid: number, code: number, reason: string): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: 'close', s: sid, code, reason }));
  }
  dropped(sid: number): void {
    if (this.streams.delete(sid)) this.setStatus({});
  }
  vpnDropped(sid: number): void {
    if (this.vpns.delete(sid)) this.setVpn({});
  }
  /** Counts one relayed VPN packet; false when it must be dropped (WireGuard copes, as with any lost packet). */
  mayRelay(): boolean {
    const day = Math.floor(Date.now() / 86_400_000); // UTC, as Cloudflare counts
    if (day !== this.relayed.day) { this.relayed = { day, n: 0 }; if (this.status.vpn.relayFull) this.setVpn({ relayFull: false }); }
    if (++this.relayed.n > (this.opts.vpnRelayPerDay ?? VPN_RELAY_PER_DAY)) {
      if (!this.status.vpn.relayFull) { this.setVpn({ relayFull: true }); this.opts.log('warn', 'vpn: today\'s share of relayed packets is used up'); }
      return false;
    }
    return this.buffered < VPN_YIELD;
  }
  get buffered(): number { return this.ws?.bufferedAmount ?? 0; }
}

/** One PC's connection to Dexterity VPN's coordinator on this PC: frames pass both ways as they are. */
class VpnStream {
  private readonly local: WebSocket;
  private backlog: Array<{ binary: boolean; data: Buffer }> = [];
  private ended = false;
  private readonly gw: RemoteGateway;
  private readonly sid: number;

  constructor(gw: RemoteGateway, sid: number, port: number, ip: unknown, country: unknown) {
    this.gw = gw;
    this.sid = sid;
    const local = new WebSocket(`ws://127.0.0.1:${port}`, {
      headers: {
        'x-forwarded-for': typeof ip === 'string' && net.isIP(ip) ? ip : 'unknown',
        ...(typeof country === 'string' && /^[A-Z0-9]{2}$/.test(country) ? { 'x-dexvpn-country': country } : {}),
      },
      // a larger frame would make the gateway close the hub's whole connection
      maxPayload: 1024 * 1024,
      perMessageDeflate: false,
      handshakeTimeout: 5000,
    });
    this.local = local;
    local.on('open', () => {
      for (const f of this.backlog.splice(0)) local.send(f.data, { binary: f.binary });
      gw.setVpn({ error: null });
    });
    local.on('message', (raw, binary) => {
      if (binary && !gw.mayRelay()) return;
      gw.sendRaw(sid, concat(new Uint8Array([binary ? 1 : 0]), raw as Buffer));
    });
    local.on('close', () => this.fail(4000, 'The VPN closed the connection'));
    local.on('error', (e: NodeJS.ErrnoException) => {
      gw.setVpn({ error: e.code === 'ECONNREFUSED' ? 'The VPN\'s coordinator is not running on the hub\'s PC' : `The VPN's coordinator did not answer (${e.code ?? e.message})` });
      this.fail(4404, 'Dexterity VPN is not running at the office');
    });
  }

  onFrame(binary: boolean, data: Buffer): void {
    if (this.ended || (binary && !this.gw.mayRelay())) return;
    if (this.local.readyState === WebSocket.OPEN) this.local.send(data, { binary });
    else if (this.backlog.length < 50) this.backlog.push({ binary, data });
  }

  private fail(code: number, reason: string): void {
    if (this.ended) return;
    this.gw.closeStream(this.sid, code, reason);
    this.end();
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.local.removeAllListeners();
    this.local.on('error', () => {});
    this.local.terminate();
    this.gw.vpnDropped(this.sid);
  }
}

/** One device's encrypted channel, replayed into the hub's own local endpoint. */
class Stream {
  private channel: Channel | null = null;
  private local: WebSocket | null = null;
  private backlog: string[] = [];
  private ended = false;
  private readonly requests = new Map<number, { req: import('node:http').ClientRequest | null; refused: boolean }>();
  private readonly gw: RemoteGateway;
  private readonly sid: number;
  private readonly ip: string;

  constructor(gw: RemoteGateway, sid: number, ip: string) { this.gw = gw; this.sid = sid; this.ip = ip; }

  private seal(type: number, body: Uint8Array): Promise<void> {
    if (!this.channel || this.ended) return Promise.resolve();
    return this.channel.seal(type, body).then((f) => this.gw.sendRaw(this.sid, f));
  }

  onFrame(data: Uint8Array): void {
    if (this.ended) return;
    if (!this.channel) {
      void hubAnswer(this.gw.hubIdentity, data).then(({ channel, answer }) => {
        this.channel = channel;
        this.gw.sendRaw(this.sid, answer);
        this.openLocal();
      }).catch(() => this.fail(4400, 'Not a Dexterity Connect device'));
      return;
    }
    void this.channel.open(data).then(({ type, body }) => this.handle(type, body)).catch(() => this.fail(4400, 'The encrypted channel broke'));
  }

  private openLocal(): void {
    const local = new WebSocket(`wss://127.0.0.1:${this.gw.opts.localPort()}/ws`, {
      rejectUnauthorized: false, // the hub talking to itself
      headers: { 'x-dex-gateway': this.gw.opts.secret, 'x-dex-remote-ip': this.ip },
      maxPayload: 8 * 1024 * 1024,
    });
    this.local = local;
    local.on('open', () => { for (const t of this.backlog.splice(0)) local.send(t); });
    local.on('message', (raw) => { void this.seal(F.TEXT, utf8(raw.toString())); });
    local.on('close', () => this.fail(4000, 'Signed out'));
    local.on('error', () => this.fail(4500, 'The hub refused the connection'));
  }

  private handle(type: number, body: Uint8Array): void {
    if (type === F.TEXT) {
      const t = fromUtf8(body);
      if (this.local?.readyState === WebSocket.OPEN) this.local.send(t);
      else if (this.backlog.length < 200) this.backlog.push(t);
      return;
    }
    if (type === F.PING) { void this.seal(F.PONG, new Uint8Array(0)); return; }
    if (type === F.REQ) { this.request(readU32(body), body.subarray(4)); return; }
    if (type === F.REQ_BODY) { const r = this.requests.get(readU32(body)); if (r?.req) r.req.write(Buffer.from(body.subarray(4))); return; }
    if (type === F.REQ_END) { const r = this.requests.get(readU32(body)); if (r?.req && !r.req.writableEnded) r.req.end(); return; }
  }

  private request(id: number, headRaw: Uint8Array): void {
    let head: { method: string; path: string; headers: Record<string, string> };
    try { head = JSON.parse(fromUtf8(headRaw)); } catch { void this.seal(F.RES_ERR, concat(u32(id), utf8('Bad request'))); return; }
    const method = String(head.method).toUpperCase();
    const path = String(head.path);
    if (!ALLOWED.some(([m, re]) => m === method && re.test(path)) || this.requests.size > 16) {
      this.requests.set(id, { req: null, refused: true });
      void this.seal(F.RES, concat(u32(id), utf8(JSON.stringify({ status: 403, headers: { 'content-type': 'application/json' } }))))
        .then(() => this.seal(F.RES_BODY, concat(u32(id), utf8(JSON.stringify({ error: 'Not available outside the office.' })))))
        .then(() => this.seal(F.RES_END, u32(id)));
      return;
    }
    const headers: Record<string, string> = {};
    for (const k of PASS_HEADERS) { const v = head.headers?.[k] ?? head.headers?.[k.replace(/(^|-)\w/g, (c) => c.toUpperCase())]; if (typeof v === 'string') headers[k] = v; }
    headers['x-dex-gateway'] = this.gw.opts.secret;
    headers['x-dex-remote-ip'] = this.ip;
    const req = https.request({ host: '127.0.0.1', port: this.gw.opts.localPort(), method, path, headers, rejectUnauthorized: false }, (res) => {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') out[k] = v;
      void this.seal(F.RES, concat(u32(id), utf8(JSON.stringify({ status: res.statusCode ?? 500, headers: out }))));
      let pending: Buffer = Buffer.alloc(0);
      const flush = (final: boolean) => {
        while (pending.length >= CHUNK || (final && pending.length)) {
          const part = pending.subarray(0, CHUNK);
          pending = pending.subarray(part.length);
          void this.seal(F.RES_BODY, concat(u32(id), new Uint8Array(part)));
        }
      };
      res.on('data', (c: Buffer) => {
        pending = pending.length ? Buffer.concat([pending, c]) : c;
        flush(false);
        // the gateway connection is slower than the disk: wait for it to drain
        if (this.gw.buffered > HIGH_WATER) {
          res.pause();
          const wait = setInterval(() => { if (this.ended || this.gw.buffered < HIGH_WATER / 2) { clearInterval(wait); res.resume(); } }, 50);
        }
      });
      res.on('end', () => { flush(true); void this.seal(F.RES_END, u32(id)); this.requests.delete(id); });
      res.on('error', () => { void this.seal(F.RES_ERR, concat(u32(id), utf8('Download interrupted'))); this.requests.delete(id); });
    });
    req.on('error', (e) => { void this.seal(F.RES_ERR, concat(u32(id), utf8(e.message))); this.requests.delete(id); });
    this.requests.set(id, { req, refused: false });
    if (method === 'GET' || method === 'HEAD') req.end();
  }

  private fail(code: number, reason: string): void {
    if (this.ended) return;
    this.gw.closeStream(this.sid, code, reason);
    this.end();
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    for (const r of this.requests.values()) r.req?.destroy();
    this.requests.clear();
    const l = this.local;
    this.local = null;
    if (l) { l.removeAllListeners(); l.on('error', () => {}); l.terminate(); }
    this.gw.dropped(this.sid);
  }
}
