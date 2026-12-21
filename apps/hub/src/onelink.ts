// Dexterity One's daily log, written by the hub from Nib's day sheets (Connect feature I2; docs/ONE-DAYLOG.md).
//
// One's daily log is the master record (owner, 4 Dec 2026). When someone sends their wrap-up to Nib, or changes a
// sent day, the hub queues that day and sends its lines to One a few seconds later (staggered per person, so ~40
// wrap-ups at 18:00 do not arrive at once). One answers per line: created, updated, or "changed" (edited in One
// since, so One's version stays and nothing here overwrites it); a line whose project is not a One job number lands
// "unassigned". One away: the day waits and is retried, and the day sheet still reaches the leads as before.
//
// The settings come from One (Settings ▸ Integrations ▸ Dexterity Connect ▸ Day sheets from Connect) as
// {"one": {url, fingerprint, token}}. The token is sealed (AES-256-GCM, one.key beside the database), never logged
// and never sent back to the Control room. One is reached over https and trusted only by its certificate's SHA-256,
// checked before the token is sent; plain http is accepted for a One on this PC (tests).
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import type { DatabaseSync } from 'node:sqlite';
import type { EventName, NibOneApproval, NibOneAsk, NibOneDay, NibOneEntry, NibOneRequest, OneAdminView, OneTestResult, PublicUser } from '@dex/core';

export class OneError extends Error {}
/** Whose day-sheet lines: the linked employee number; an email only for a One from before the verified link, which knows nothing else. */
export type OneWho = { uid: number } | { email: string };

/** A day-sheet line as One's daily log takes it. */
export interface OneLine { ref: string; job: string | null; task: string; description: string | null; planned: number | null; actual: number | null }
export interface OneResult { ref: string; id: number; status: 'created' | 'updated' | 'changed'; unassigned?: boolean }

export interface OneHost {
  db: DatabaseSync;
  dataDir: string;
  meta: (key: string) => string;
  setMeta: (key: string, value: string) => void;
  toAdmins: (name: EventName, data: unknown) => void;
  audit: (actor: string | null, action: string, target: string | null, detail?: unknown) => void;
  log: (level: 'info' | 'warn' | 'error', msg: string, extra?: Record<string, unknown>) => void;
  now: () => number;
  /** The day's lines for One and whose they are; null when nothing goes (the person turned the link off, is not linked, or the day is leave). */
  sheet: (userId: string, date: string) => { who: OneWho; lines: OneLine[] } | null;
  /** The bridge as Nib holds it, for the Control room. */
  bridge?: () => { links: number; held: { n: number; of: number; at: number } | null };
  /** An administrator let the held cancellations through, or took a rebuilt One as this office's. */
  released?: () => void;
  adopted?: () => void;
  /** One's answer for the day (null: One refused the day; the reason is logged). */
  saved: (userId: string, date: string, results: OneResult[] | null) => void;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS one_queue (
  user_id TEXT NOT NULL, date TEXT NOT NULL, due_at INTEGER NOT NULL, first_at INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, error TEXT,
  PRIMARY KEY (user_id, date)
);`;

const TIMEOUT_MS = 8000;
const MAX_BODY = 1_000_000;
/** Spread of the send after a wrap-up, per person. */
const STAGGER_MS = 20_000;
/** Waits after a failure: 1, 5, 15, 30 minutes, then hourly; given up after 7 days. */
const BACKOFF_MIN = [1, 5, 15, 30, 60];
const GIVE_UP_MS = 7 * 86400_000;

const hex = (fp: string): string => fp.replace(/[^0-9a-f]/gi, '').toLowerCase();
const loopback = (host: string): boolean => host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** One's wall-clock time ("2026-12-10T11:05:00", no zone) as a moment, in this hub's time zone: the hub sits in the office, as One does. */
export function officeTime(v: unknown): number | null {
  const m = typeof v === 'string' ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(v) : null;
  if (!m) return null;
  const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0)).getTime();
  return Number.isFinite(t) ? t : null;
}

/**
 * One's /api/connect/person/read answer as Nib shows it. Only what One sent is kept: a field One did not send stays
 * null or empty, never guessed. `ask` is what One's attendance flags leave open for the person today.
 */
export function oneDayFrom(raw: unknown, date: string, at: number): NibOneDay {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const list = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v : []).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  const att = (r.attendance && typeof r.attendance === 'object' ? r.attendance : {}) as Record<string, unknown>;
  const flags = Array.isArray(att.flags) ? att.flags.filter((f): f is string => typeof f === 'string') : [];
  const perms = list(r.permissions);
  const leaves = list(r.leaves);
  // a request that is not rejected already answers the flag: One would not ask again, so neither does Nib
  const asked = (kind: string) => perms.some((p) => p.day === date && p.kind === kind && p.status !== 'Rejected');
  const leaveToday = leaves.some((l) => l.status !== 'Rejected' && typeof l.from_date === 'string' && typeof l.to_date === 'string' && l.from_date <= date && l.to_date >= date);
  const lateMin = num(att.late_min) ?? 0;
  let ask: NibOneAsk | null = null;
  if (att.status === 'excused' || r.on_leave === true) ask = null;
  else if (flags.includes('absent') && !leaveToday) ask = { kind: 'absent' };
  else if (flags.includes('late') && lateMin > 0 && !asked('late')) ask = { kind: 'late', minutes: lateMin, at: str(att.first_in, 30) };
  else if (flags.includes('early') && !asked('early')) ask = { kind: 'early' };
  else if (flags.includes('missing_out')) ask = { kind: 'missing_out' };
  const requests: NibOneRequest[] = [
    ...leaves.map((l) => ({ id: num(l.id) ?? 0, kind: 'leave' as const, what: [str(l.type, 30), str(l.half, 20)].filter(Boolean).join(' · ') || 'Leave', from: str(l.from_date, 10) ?? '', to: str(l.to_date, 10) ?? '', status: str(l.status, 30) ?? '' })),
    ...perms.map((p) => ({ id: num(p.id) ?? 0, kind: 'permission' as const, what: `${p.kind === 'early' ? 'Early' : 'Late'}${num(p.minutes) !== null ? ` ${num(p.minutes)} min` : ''}`, from: str(p.day, 10) ?? '', to: str(p.day, 10) ?? '', status: str(p.status, 30) ?? '' })),
  ].filter((x) => x.id && x.from && x.status);
  const t = (r.timer && typeof r.timer === 'object' ? r.timer : null) as Record<string, unknown> | null;
  return {
    date, at, working: r.working !== false, holiday: str(r.holiday, 120), onLeave: r.on_leave === true,
    firstIn: str(att.first_in, 30), lastOut: str(att.last_out, 30), ask, permsLeft: num(r.perms_left),
    leaveTypes: (Array.isArray(r.leave_types) ? r.leave_types : []).filter((x): x is string => typeof x === 'string').slice(0, 8),
    tasks: list(r.tasks).slice(0, 60).map((x) => ({
      id: num(x.id) ?? 0, name: str(x.name, 200) ?? '', job: str(x.job, 60), status: str(x.status, 40) ?? '', due: str(x.due, 30), assignedBy: str(x.assigned_by, 120),
      done: x.done === true, minutesToday: Math.max(0, Math.round(num(x.minutes_today) ?? 0)), runningSince: str(x.running_since, 30),
    })).filter((x) => x.id && x.name),
    timer: t && str(t.name, 200) && str(t.since, 30) ? { taskId: num(t.task_id), name: str(t.name, 200)!, job: str(t.job, 60), since: str(t.since, 30)!, sinceAt: officeTime(t.since) } : null,
    requiredOut: str(att.required_out, 30), permMaxMin: num(r.perm_max_min),
    requests,
    approvals: list(r.approvals).slice(0, 60).map((x): NibOneApproval => ({
      id: num(x.id) ?? 0, kind: x.kind === 'permission' ? 'permission' : 'leave', who: str(x.who, 120) ?? '', title: str(x.title, 120) ?? '', from: str(x.from, 10) ?? '', to: str(x.to, 10) ?? '',
      days: num(x.days), reason: str(x.reason, 500), status: str(x.status, 30) ?? '',
    })).filter((x) => x.id && x.who && x.from && (x.kind === 'leave' || x.kind === 'permission')),
  };
}

/** One person in One's office read, by One's employee number. */
export interface OneOfficeTask { id: number; name: string; job: string | null; done: boolean; minutes: number; running: boolean; assignedBy: string | null }
export interface OneOfficePerson { uid: number; firstIn: string | null; leave: 'day' | 'half' | null; site: boolean; tasksOpen: number; tasksDone: number; minutes: number; running: string | null; tasks: OneOfficeTask[] }
/** A leave in One that has not ended. `status` is One's word: Pending, Lead approved, Approved or Rejected. */
export interface OneOfficeLeave { id: number; uid: number; type: string; from: string; to: string; half: 'am' | 'pm' | null; status: string }
/** `gone`: of the leave numbers the hub asked about, those One has a record of taking off. `office`: One's own name for itself. */
export interface OneOffice { date: string; at: number; office: string; people: OneOfficePerson[]; leaves: OneOfficeLeave[]; gone: number[] }
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
/**
 * One's /api/connect/office/read answer. Nib takes leave notes off on the strength of this list, so it is used whole or not at
 * all: an answer for another day, from another One, without its lists, with a person or a leave that cannot be read (no
 * number, dates or status), or naming as gone a leave that was not asked about, is refused, and then nothing is made or removed.
 */
export function oneOfficeFrom(raw: unknown, date: string, at: number, asked: number[] = []): OneOffice {
  const bad = () => new OneError('Dexterity One sent an office read that cannot be used. Nothing was changed.');
  if (!raw || typeof raw !== 'object') throw bad();
  const r = raw as Record<string, unknown>;
  if (r.day !== date || !Array.isArray(r.people) || !Array.isArray(r.leaves) || !Array.isArray(r.gone) || r.leaves.length > 5000 || r.people.length > 5000) throw bad();
  if (typeof r.office !== 'string' || !/^[0-9a-f]{8,64}$/.test(r.office)) throw bad();
  const pos = (v: unknown) => { const n = num(v); return n !== null && Number.isInteger(n) && n > 0 ? n : 0; };
  const gone = r.gone.map(pos);
  if (gone.some((g) => !g || !asked.includes(g)) || new Set(gone).size !== gone.length) throw bad();
  const list = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v : []).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  const n0 = (v: unknown) => Math.max(0, Math.round(num(v) ?? 0));
  const people = list(r.people).map((x) => ({
      uid: pos(x.uid), firstIn: str(x.first_in, 30), leave: x.leave === 'day' ? 'day' as const : typeof x.leave === 'string' && x.leave ? 'half' as const : null, site: x.site === true,
      tasksOpen: n0(x.tasks_open), tasksDone: n0(x.tasks_done), minutes: n0(x.minutes), running: str(x.running, 200),
      tasks: list(x.tasks).slice(0, 30).map((t) => ({ id: num(t.id) ?? 0, name: str(t.name, 200) ?? '', job: str(t.job, 60), done: t.done === true, minutes: n0(t.minutes), running: t.running === true, assignedBy: str(t.assigned_by, 120) })).filter((t) => t.id > 0 && t.name),
    })).filter((x) => x.uid);
  if (people.length !== r.people.length || new Set(people.map((x) => x.uid)).size !== people.length) throw bad();
  return { date, at, office: r.office, people, leaves: leaves(r.leaves as unknown[]), gone };
  function leaves(rowsIn: unknown[]): OneOfficeLeave[] {
    const out = list(rowsIn).map((x) => ({
      id: pos(x.id), uid: pos(x.uid), type: str(x.type, 30) ?? '', from: isDay(x.from_date) ? x.from_date : '', to: isDay(x.to_date) ? x.to_date : '',
      half: x.half === 'First half' ? 'am' as const : x.half === 'Second half' ? 'pm' as const : null, status: str(x.status, 30) ?? '',
    })).filter((x) => x.id > 0 && x.uid > 0 && x.from && x.to && x.to >= x.from && x.status);
    if (out.length !== rowsIn.length || new Set(out.map((x) => x.id)).size !== out.length) throw bad();
    return out;
  }
}

export class Refused extends OneError {
  readonly status: number;
  /** One's own words, when it gave any. */
  readonly said: string | null;
  constructor(msg: string, status: number, said: string | null = null) { super(msg); this.status = status; this.said = said; }
}
/** This One has no bridge (or not the part asked for): Nib then works as it does without One. */
export class OneOlder extends OneError {}
/** One did not answer in time, or the connection was lost after the request went out: what was sent may have been taken all the same, so nothing is concluded from it. */
export class OneSilent extends OneError {}
/** What a Dexterity One offers the hub: `bridge` 0 = day sheets only (older); 3 = the bridge by linked employee number (1 and 2 were never released). `office`: One's own name for itself. */
export interface OneCaps { bridge: number; office: string | null; permMaxMin: number | null; /** One answers a repeated request name with the request it made. */ refs: boolean }
/** One not taking the hub's token (401, or a 403 without words): the link's trouble, never one person's or one request's. */
export const tokenRefused = (err: unknown): boolean => err instanceof Refused && (err.status === 401 || (err.status === 403 && !err.said));
/** The least `bridge` this hub works with. */
export const BRIDGE = 3;
/** The server at One's address is not the One this hub was linked to. */
export class OneForeign extends OneError {}

export class OneLink {
  private readonly h: OneHost;
  private key: Buffer | null = null;
  private running = false;

  constructor(host: OneHost) {
    this.h = host;
    host.db.exec(SCHEMA);
  }

  // ------------------------------------------------------------ settings
  private config(): { url: string | null; fingerprint: string | null; token: string | null } {
    return { url: this.h.meta('one_url') || null, fingerprint: this.h.meta('one_fp') || null, token: this.unseal(this.h.meta('one_token')) };
  }
  configured(): boolean { const c = this.config(); return !!(c.url && c.token && (c.fingerprint || c.url.startsWith('http:'))); }

  adminView(): OneAdminView {
    const c = this.config();
    let lastTest: OneTestResult | null = null;
    try { lastTest = this.h.meta('one_last_test') ? JSON.parse(this.h.meta('one_last_test')) as OneTestResult : null; } catch { lastTest = null; }
    const waiting = (this.h.db.prepare('SELECT COUNT(*) AS n FROM one_queue WHERE failed = 0').get() as { n: number }).n;
    const failing = (this.h.db.prepare('SELECT user_id, date, tries, error FROM one_queue WHERE error IS NOT NULL ORDER BY date DESC, user_id LIMIT 20').all() as Array<{ user_id: string; date: string; tries: number; error: string }>)
      .map((r) => ({ userId: r.user_id, date: r.date, tries: r.tries, error: r.error }));
    return { url: c.url, fingerprint: c.fingerprint, configured: this.configured(), waiting, failing, lastTest, links: this.h.bridge?.().links ?? 0, held: this.h.bridge?.().held ?? null, foreign: this.foreign() };
  }
  private pushAdmins(): void { this.h.toAdmins('admin.one', this.adminView()); }

  private sealKey(): Buffer {
    if (this.key) return this.key;
    const file = path.join(this.h.dataDir, 'one.key');
    try {
      const k = fs.readFileSync(file);
      if (k.length === 32) { this.key = k; return k; }
    } catch { /* first use */ }
    const k = crypto.randomBytes(32);
    fs.writeFileSync(file, k, { mode: 0o600 });
    this.key = k;
    return k;
  }
  private seal(text: string): string {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.sealKey(), iv);
    const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return `v1.${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')}`;
  }
  private unseal(sealed: string | null | undefined): string | null {
    if (!sealed || !sealed.startsWith('v1.')) return null;
    try {
      const raw = Buffer.from(sealed.slice(3), 'base64');
      const d = crypto.createDecipheriv('aes-256-gcm', this.sealKey(), raw.subarray(0, 12));
      d.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
    } catch { return null; }
  }

  private configure(me: PublicUser, d: Record<string, unknown>): OneAdminView {
    if (d.clear) {
      for (const k of ['one_url', 'one_fp', 'one_token', 'one_last_test']) this.h.setMeta(k, '');
      this.capsAt = 0; this.capsValue = null;
      this.h.db.prepare('DELETE FROM one_queue').run();
      this.h.audit(me.id, 'one.config', null, { cleared: true });
    } else {
      let one: { url?: unknown; fingerprint?: unknown; token?: unknown } | undefined;
      try { one = (JSON.parse(String(d.settings ?? '')) as { one?: typeof one }).one; } catch { one = undefined; }
      const bad = () => new OneError('Paste the settings Dexterity One showed under Settings ▸ Integrations ▸ Dexterity Connect ▸ Day sheets from Connect.');
      if (!one || typeof one.url !== 'string' || typeof one.token !== 'string' || !/^dxo_[\w-]{20,200}$/.test(one.token)) throw bad();
      let u: URL;
      try { u = new URL(one.url); } catch { throw bad(); }
      if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback(u.hostname))) throw new OneError('Dexterity One must be reached over https.');
      const fp = typeof one.fingerprint === 'string' ? hex(one.fingerprint) : '';
      if (u.protocol === 'https:' && fp.length !== 64) throw bad();
      this.h.setMeta('one_url', u.origin);
      this.h.setMeta('one_fp', fp);
      this.h.setMeta('one_token', this.seal(one.token));
      this.h.setMeta('one_last_test', '');
      this.capsAt = 0; this.capsValue = null;
      // the audit names the server, never the token
      this.h.audit(me.id, 'one.config', null, { url: u.origin });
    }
    const view = this.adminView();
    this.h.toAdmins('admin.one', view);
    return view;
  }

  // ------------------------------------------------------------ talking to One
  /** POST a JSON body to One. https: the certificate is checked against the fingerprint before anything is sent. */
  private post(p: string, body: unknown): Promise<unknown> {
    const c = this.config();
    if (!c.url || !c.token) return Promise.reject(new OneError('Dexterity One is not connected to the hub.'));
    const u = new URL(p, `${c.url}/`);
    const data = Buffer.from(JSON.stringify(body));
    const token = c.token;
    return new Promise((resolve, reject) => {
      const send = (sock?: tls.TLSSocket) => {
        const req = http.request({
          host: u.hostname, port: Number(u.port || (u.protocol === 'https:' ? 443 : 80)), path: u.pathname, method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': data.length, accept: 'application/json' },
          ...(sock ? { createConnection: () => sock } : {}),
        }, (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (b: Buffer) => { size += b.length; if (size > MAX_BODY) req.destroy(new OneError('Dexterity One sent too much.')); else chunks.push(b); });
          res.on('end', () => {
            const st = res.statusCode ?? 0;
            let json: unknown = null;
            try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* not JSON */ }
            const said = json && typeof json === 'object' && typeof (json as { error?: unknown }).error === 'string' ? (json as { error: string }).error.slice(0, 200) : null;
            // 401 is the token. 403 with words is One's own rule ("this request is not waiting for you"), passed on as it is
            if (st === 401 || (st === 403 && !said)) reject(new Refused('Dexterity One refused the token. Make a new one in One and paste its settings here.', st, said));
            else if (st >= 400 && st < 500) reject(new Refused(said ? `Dexterity One: ${said}` : `Dexterity One answered ${st}.`, st, said));
            else if (st !== 200) reject(new OneError(`Dexterity One answered ${st}.`));
            else if (json === null) reject(new OneError('Dexterity One sent something that is not JSON.'));
            else resolve(json);
          });
        });
        req.setTimeout(TIMEOUT_MS, () => req.destroy(new OneSilent('Dexterity One did not answer in time.')));
        // a connection that was made and then lost: One may have taken what was sent, exactly as with no answer in time.
        // One never reached at all (nothing listening, no route) took nothing
        let reached = !!sock;
        req.on('socket', (s) => { if (!s.connecting) reached = true; else s.once('connect', () => { reached = true; }); });
        req.on('error', (err) => reject(err instanceof OneError ? err : reached ? new OneSilent('Dexterity One dropped the connection before it answered.') : new OneError('Dexterity One could not be reached.')));
        req.end(data);
      };
      if (u.protocol === 'http:') { send(); return; }
      const sock = tls.connect({ host: u.hostname, port: Number(u.port || 443), servername: net.isIP(u.hostname) ? undefined : u.hostname, rejectUnauthorized: false });
      const t = setTimeout(() => sock.destroy(new OneError('Dexterity One did not answer in time.')), TIMEOUT_MS);
      sock.once('error', (err) => { clearTimeout(t); reject(err instanceof OneError ? err : new OneError('Dexterity One could not be reached.')); });
      sock.once('secureConnect', () => {
        clearTimeout(t);
        if (hex(sock.getPeerX509Certificate()?.fingerprint256 ?? '') !== c.fingerprint) {
          sock.destroy();
          reject(new OneError('Dexterity One presented a different certificate. Paste its settings again if its certificate was renewed.'));
          return;
        }
        send(sock);
      });
    });
  }

  /** The token and the address work: One answers a read for nobody with "no such person" (404), not 401. */
  async test(): Promise<OneTestResult> {
    const at = this.h.now();
    try {
      await this.post('/api/connect/dlog/read', { email: '', day: new Date(at).toISOString().slice(0, 10) });
      return { ok: true, error: null, at };
    } catch (err) {
      if (err instanceof Refused && err.status === 404) return { ok: true, error: null, at };
      return { ok: false, error: err instanceof OneError ? err.message : 'Dexterity One could not be asked.', at };
    }
  }

  /** A person's lines in One's daily log for a date. */
  async read(who: OneWho, date: string): Promise<NibOneEntry[]> {
    const r = await this.post('/api/connect/dlog/read', { ...who, day: date }) as { entries?: unknown };
    return (Array.isArray(r?.entries) ? r.entries : []).slice(0, 200).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object').map((x) => ({
      id: num(x.id) ?? 0, job: str(x.job, 60), task: str(x.task, 200), description: str(x.description, 1000), planned: num(x.planned), actual: num(x.actual),
      fromConnect: x.source === 'connect' && typeof x.ref === 'string' && x.ref.startsWith('nib:'),
    }));
  }

  private capsAt = 0;
  private capsValue: OneCaps | null = null;
  private capsAsking: Promise<OneCaps> | null = null;
  /**
   * What this One offers, asked from One itself (`/api/connect/hello`), never guessed from how another call failed. A One from
   * before the bridge has no such path and refuses it like any unknown one; the day-sheet read then tells a withdrawn token
   * (refused too) from an older One (answers). Kept ten minutes (an older One: two, so an update is noticed soon); a One that
   * cannot be reached is not remembered at all.
   */
  caps(): Promise<OneCaps> {
    const now = this.h.now();
    if (this.capsValue && now - this.capsAt < (this.capsValue.bridge ? 600_000 : 120_000) && now >= this.capsAt) return Promise.resolve(this.capsValue);
    this.capsAsking ??= (async () => {
      try {
        let v: OneCaps;
        try {
          const r = await this.post('/api/connect/hello', {}) as Record<string, unknown>;
          v = { bridge: Math.max(1, Math.floor(num(r?.bridge) ?? 1)), office: typeof r?.office === 'string' && /^[0-9a-f]{8,64}$/.test(r.office) ? r.office : null, permMaxMin: num(r?.perm_max_min), refs: r?.refs === true };
        } catch (err) {
          if (!(err instanceof Refused) || (err.status !== 401 && err.status !== 404)) throw err;
          const t = await this.test();
          if (!t.ok) throw err.status === 401 ? err : new OneError(t.error ?? 'Dexterity One could not be asked.');
          v = { bridge: 0, office: null, permMaxMin: null, refs: false };
        }
        // the first One this hub talks to (with the bridge) is its One: links and leave notes are that One's numbers
        if (v.bridge >= BRIDGE && v.office && !this.h.meta('one_office')) this.h.setMeta('one_office', v.office);
        const was = this.capsValue;
        this.capsValue = v; this.capsAt = this.h.now();
        if (!was || was.bridge !== v.bridge || was.office !== v.office) this.pushAdmins();
        return v;
      } finally { this.capsAsking = null; }
    })();
    return this.capsAsking;
  }
  /** What was last learnt about this One, if that is still fresh; null when it has to be asked. */
  capsKnown(): OneCaps | null { const now = this.h.now(); return this.capsValue && now >= this.capsAt && now - this.capsAt < (this.capsValue.bridge ? 600_000 : 120_000) ? this.capsValue : null; }
  /** Whether this One takes leave and requests from Connect, as last learnt (however long ago); false until it has been asked. */
  bridgeLast(): boolean { return (this.capsValue?.bridge ?? 0) >= BRIDGE; }
  /** As last learnt: the server answering is another One than the one this hub's links belong to. */
  foreign(): boolean { const known = this.h.meta('one_office'); return !!known && !!this.capsValue?.office && this.capsValue.bridge >= BRIDGE && this.capsValue.office !== known; }
  /** The bridge can be used: this One has it, and it is the One this hub was linked to. Throws OneOlder, OneForeign or why One could not be asked. */
  /**
   * Ask a bridge path. A 401 there is either the token, or a One put back to a build from before the bridge (which answers a
   * path it does not have as it answers a stranger). Which one is asked of One at once, never assumed and never waited ten
   * minutes for: an older One is said to be older, and only a token One really refuses is called refused.
   */
  private async ask(p: string, body: unknown): Promise<unknown> {
    try { return await this.post(p, body); } catch (err) {
      if (!(err instanceof Refused) || err.status !== 401) throw err;
      this.capsAt = 0;
      const c = await this.caps();
      if (c.bridge < BRIDGE) throw new OneOlder('This Dexterity One is older than the bridge. Update Dexterity One to see your day here.');
      throw err;
    }
  }
  /** Whether this One has ever said what it offers since the hub started. */
  capsSeen(): boolean { return this.capsValue !== null; }
  async ready(): Promise<OneCaps> {
    const c = await this.caps();
    if (c.bridge < BRIDGE) throw new OneOlder(c.bridge ? 'This Dexterity One is older than this part of the bridge. Update Dexterity One.' : 'This Dexterity One is older than the bridge. Update Dexterity One to see your day here.');
    if (!c.office || this.foreign()) throw new OneForeign('The server answering is not the Dexterity One this office was linked to (its database was replaced or restored). Nothing is read or changed until an administrator confirms it in the Control room.');
    return c;
  }
  /**
   * A person's day in One (the bridge), read fresh. Two devices of one person asking within 30 s share one read;
   * a failed read is never answered from an older one.
   */
  private dayCache = new Map<string, { at: number; day: NibOneDay }>();
  async person(uid: number, date: string): Promise<NibOneDay> {
    const key = `${uid}|${date}`;
    const now = this.h.now();
    const hit = this.dayCache.get(key);
    if (hit && now - hit.at < 30_000) return hit.day;
    this.dayCache.delete(key);
    await this.ready();
    const day = oneDayFrom(await this.ask('/api/connect/person/read', { uid, day: date }), date, now);
    if (this.dayCache.size > 500) this.dayCache.clear();
    this.dayCache.set(key, { at: now, day });
    return day;
  }

  /** The employee an email names in One, when it names exactly one (One makes the link on its side too); null otherwise. */
  async linkFind(email: string, actor: string): Promise<{ id: number; name: string } | null> {
    await this.ready();
    const r = await this.ask('/api/connect/link/find', { email, actor }) as Record<string, unknown>;
    const id = num(r?.id);
    return id !== null && Number.isInteger(id) && id > 0 ? { id, name: str(r.name, 120) ?? '' } : null;
  }
  /**
   * The employee who signs in to One with this email and password. Only One checks the password (its own limits and its
   * temporary-password rule apply); here it is passed on over the pinned connection and kept nowhere: not stored, logged or cached.
   */
  async linkVerify(email: string, password: string, actor: string): Promise<{ id: number; name: string }> {
    await this.ready();
    let r: Record<string, unknown>;
    try { r = await this.post('/api/connect/link/verify', { email, password, actor }) as Record<string, unknown>; } catch (err) {
      // here a 401 with One's words is the password, not the hub's token; unless One was put back to before the bridge meanwhile
      if (err instanceof Refused && err.status === 401 && err.said) {
        this.capsAt = 0;
        if ((await this.caps()).bridge < BRIDGE) throw new OneOlder('This Dexterity One is older than the bridge. Update Dexterity One to see your day here.');
        throw new Refused(`Dexterity One: ${err.said}`, 400);
      }
      throw err;
    }
    const id = num(r?.id);
    if (id === null || !Number.isInteger(id) || id <= 0) throw new OneError('Dexterity One did not say who signed in.');
    return { id, name: str(r.name, 120) ?? '' };
  }
  async linkDrop(uid: number, actor: string): Promise<void> {
    await this.ready();
    this.dayCache.clear();
    await this.ask('/api/connect/link/drop', { uid, actor });
  }

  /** A leave or permission request, made in One by the linked employee as themselves; One's rules decide and its answer is passed on as it is. */
  async apply(what: 'leave' | 'permission', uid: number, body: Record<string, unknown>, actor: string, ref?: string): Promise<number | null> {
    await this.ready();
    this.dayCache.clear();
    // `ref` names this request: One answers a repeat of it with the request it already made, so asking again never makes two
    const r = await this.ask(`/api/connect/${what}/apply`, { ...body, uid, actor, ...(ref ? { ref } : {}) }) as { id?: unknown };
    return num(r?.id);
  }
  /** Approve or reject as the linked employee: One's rules say whether it is theirs to decide and what the request becomes. */
  async decide(what: 'leave' | 'permission', uid: number, id: number, action: 'approve' | 'reject', note: string, actor: string): Promise<void> {
    await this.ready();
    this.dayCache.clear();
    await this.ask(`/api/connect/${what}/decide`, { uid, id, action, actor, ...(note ? { note } : {}) });
  }
  /** Cancel a leave in One as the linked employee (their own, before the final decision; any, for the management). */
  async cancelLeave(uid: number, id: number, actor: string): Promise<void> {
    await this.ready();
    this.dayCache.clear();
    await this.ask('/api/connect/leave/cancel', { uid, id, actor });
  }
  /**
   * The linked people's day in One, in one read: attendance, tasks, every leave of theirs that has not ended, and which of
   * the leave numbers the hub holds a note for (`linked`) One has taken off. Never cached.
   */
  async office(date: string, linked: number[] = []): Promise<OneOffice> {
    const c = await this.ready();
    const at = this.h.now();
    const o = oneOfficeFrom(await this.ask('/api/connect/office/read', { day: date, linked }), date, at, linked);
    if (o.office !== c.office) { this.capsAt = 0; throw new OneForeign('Dexterity One answered as another server than a moment ago. Nothing was changed.'); }
    return o;
  }

  // ------------------------------------------------------------ the queue
  /** A day to send (again): after a few seconds' stagger, or at once. Replaces what was waiting for that day. */
  queue(userId: string, date: string, now = this.h.now()): void {
    if (!this.configured()) return;
    const stagger = crypto.createHash('sha256').update(userId).digest().readUInt32BE(0) % STAGGER_MS;
    this.h.db.prepare(`INSERT INTO one_queue (user_id, date, due_at, first_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, date) DO UPDATE SET due_at = excluded.due_at, tries = 0, failed = 0, error = NULL`).run(userId, date, now + stagger, now);
  }

  /** Days still waiting for a person (their chips say "waiting"). */
  waitingFor(userId: string): string[] {
    return (this.h.db.prepare('SELECT date FROM one_queue WHERE user_id = ? AND failed = 0').all(userId) as Array<{ date: string }>).map((r) => r.date);
  }

  /** Send the days that are due (all waiting days with `all`: the Control room's Send now, and tests). */
  async run(all = false): Promise<void> {
    if (this.running || !this.configured()) return;
    this.running = true;
    try {
      const now = this.h.now();
      const due = this.h.db.prepare(`SELECT user_id, date, first_at, tries FROM one_queue WHERE failed = 0 ${all ? '' : 'AND due_at <= ?'} ORDER BY due_at LIMIT 50`)
        .all(...(all ? [] : [now])) as Array<{ user_id: string; date: string; first_at: number; tries: number }>;
      let touched = false;
      // whose lines they are (the linked number, or for an older One the email) depends on what One offers: asked first, so a
      // hub that has just started sends nothing by email that should go by the link
      const unknown: unknown = due.length ? await this.caps().then(() => null, (e: unknown) => e ?? new OneError('Dexterity One could not be asked.')) : null;
      for (const r of due) {
        touched = true;
        let sheet: ReturnType<OneHost['sheet']> = null;
        try {
          if (unknown) throw unknown;
          sheet = this.h.sheet(r.user_id, r.date);
          if (!sheet || !sheet.lines.length) { this.h.db.prepare('DELETE FROM one_queue WHERE user_id = ? AND date = ?').run(r.user_id, r.date); continue; }
          const ans = await this.post('/api/connect/dlog/write', { ...sheet.who, day: r.date, entries: sheet.lines }) as { results?: unknown };
          const results = (Array.isArray(ans?.results) ? ans.results : []).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
            .map((x) => ({ ref: String(x.ref ?? ''), id: num(x.id) ?? 0, status: (['created', 'updated', 'changed'] as const).find((s) => s === x.status) ?? 'updated', unassigned: x.unassigned === true }));
          this.h.db.prepare('DELETE FROM one_queue WHERE user_id = ? AND date = ?').run(r.user_id, r.date);
          this.h.saved(r.user_id, r.date, results);
        } catch (err) {
          const msg = err instanceof OneError ? err.message : 'Dexterity One could not be asked.';
          const tries = r.tries + 1;
          // sent by the linked number and refused: a One put back to before the bridge does not know the number. Asked afresh;
          // if it is older now, the day goes again in a minute the way that One takes it (by email), and is not marked failed
          if (sheet && 'uid' in sheet.who && err instanceof Refused) {
            this.capsAt = 0;
            const c = await this.caps().catch(() => null);
            if (c && c.bridge < BRIDGE) {
              // the rows after this one are made out by email now: nothing more is asked afresh in this run
              this.h.db.prepare('UPDATE one_queue SET due_at = ?, tries = ?, error = ? WHERE user_id = ? AND date = ?').run(now + 60_000, tries, 'Dexterity One is older than the bridge: sent again by email.', r.user_id, r.date);
              continue;
            }
            if (!c) {
              // One cannot say what it offers: the rest would go the same way, so the run stops here and all of it waits a minute
              this.h.db.prepare('UPDATE one_queue SET tries = ?, error = ? WHERE user_id = ? AND date = ?').run(tries, msg, r.user_id, r.date);
              this.h.db.prepare('UPDATE one_queue SET due_at = MAX(due_at, ?) WHERE failed = 0').run(now + 60_000);
              break;
            }
          }
          // a refusal of this day (no such person in One, bad data) is not retried; a refused token or One away is
          if (err instanceof Refused && err.status !== 401 && err.status !== 403) {
            this.h.db.prepare('UPDATE one_queue SET failed = 1, tries = ?, error = ? WHERE user_id = ? AND date = ?').run(tries, msg, r.user_id, r.date);
            this.h.saved(r.user_id, r.date, null);
            this.h.log('warn', 'one refused a day sheet', { userId: r.user_id, date: r.date, error: msg });
          } else if (now - r.first_at > GIVE_UP_MS) {
            this.h.db.prepare('UPDATE one_queue SET failed = 1, tries = ?, error = ? WHERE user_id = ? AND date = ?').run(tries, `Given up after 7 days: ${msg}`, r.user_id, r.date);
            this.h.saved(r.user_id, r.date, null);
            this.h.log('warn', 'one day sheet given up', { userId: r.user_id, date: r.date, error: msg });
          } else {
            const wait = BACKOFF_MIN[Math.min(tries, BACKOFF_MIN.length) - 1] * 60_000;
            this.h.db.prepare('UPDATE one_queue SET due_at = ?, tries = ?, error = ? WHERE user_id = ? AND date = ?').run(now + wait, tries, msg, r.user_id, r.date);
            // One away, or not taking the hub's token: the rest would fail the same way. The run stops at the first one and
            // every waiting day backs off together, so a withdrawn token costs one refused call a run, not one for each day.
            // One person's refusal in One's words ("not linked from Connect") is theirs alone: the others go on
            if (!(err instanceof Refused) || tokenRefused(err)) { this.h.db.prepare('UPDATE one_queue SET due_at = MAX(due_at, ?) WHERE failed = 0').run(now + wait); break; }
          }
        }
      }
      if (touched) this.pushAdmins();
    } finally {
      this.running = false;
    }
  }

  // ------------------------------------------------------------ the Control room
  async handle(op: string, me: PublicUser, d: Record<string, unknown>): Promise<unknown> {
    if (!op.startsWith('admin.one.')) return undefined;
    if (me.role !== 'owner' && me.role !== 'admin') throw new OneError('Only administrators can do that.');
    if (op === 'admin.one.get') return this.adminView();
    if (op === 'admin.one.set') return this.configure(me, d);
    if (op === 'admin.one.test') {
      const r = await this.test();
      this.h.setMeta('one_last_test', JSON.stringify(r));
      this.pushAdmins();
      if (!r.ok) this.h.log('warn', 'one test failed', { error: r.error });
      return r;
    }
    if (op === 'admin.one.release') { this.h.released?.(); this.h.audit(me.id, 'one.release', null, {}); return this.adminView(); }
    if (op === 'admin.one.adopt') {
      const c = await this.caps();
      if (c.bridge < BRIDGE || !c.office) throw new OneError('This Dexterity One has no bridge to adopt.');
      this.h.setMeta('one_office', c.office);
      this.h.adopted?.();
      this.h.audit(me.id, 'one.adopt', null, { office: c.office });
      return this.adminView();
    }
    if (op === 'admin.one.send') {
      this.h.db.prepare('UPDATE one_queue SET failed = 0, tries = 0, error = NULL').run();
      await this.run(true);
      return this.adminView();
    }
    return undefined;
  }
}
