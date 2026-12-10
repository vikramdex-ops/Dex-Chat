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
import type { NibOneApproval, NibOneAsk, NibOneDay, NibOneEntry, NibOneRequest, OneAdminView, OneTestResult, PublicUser } from '@dex/core';

export class OneError extends Error {}

/** A day-sheet line as One's daily log takes it. */
export interface OneLine { ref: string; job: string | null; task: string; description: string | null; planned: number | null; actual: number | null }
export interface OneResult { ref: string; id: number; status: 'created' | 'updated' | 'changed'; unassigned?: boolean }

export interface OneHost {
  db: DatabaseSync;
  dataDir: string;
  meta: (key: string) => string;
  setMeta: (key: string, value: string) => void;
  toAdmins: (name: string, data: unknown) => void;
  audit: (actor: string | null, action: string, target: string | null, detail?: unknown) => void;
  log: (level: 'info' | 'warn' | 'error', msg: string, extra?: Record<string, unknown>) => void;
  now: () => number;
  /** The day's lines for One; null when nothing goes (the person turned the link off, has no email, or the day is leave). */
  sheet: (userId: string, date: string) => { email: string; lines: OneLine[] } | null;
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
    timer: t && str(t.name, 200) && str(t.since, 30) ? { taskId: num(t.task_id), name: str(t.name, 200)!, job: str(t.job, 60), since: str(t.since, 30)! } : null,
    requests,
    approvals: list(r.approvals).slice(0, 60).map((x): NibOneApproval => ({
      id: num(x.id) ?? 0, kind: x.kind === 'permission' ? 'permission' : 'leave', who: str(x.who, 120) ?? '', title: str(x.title, 120) ?? '', from: str(x.from, 10) ?? '', to: str(x.to, 10) ?? '',
      days: num(x.days), reason: str(x.reason, 500), status: str(x.status, 30) ?? '',
    })).filter((x) => x.id && x.who && x.from && (x.kind === 'leave' || x.kind === 'permission')),
  };
}

/** One person in One's office read, by the email One knows them by. */
export interface OneOfficePerson { email: string; firstIn: string | null; leave: 'day' | 'half' | null; site: boolean; tasksOpen: number; tasksDone: number; minutes: number; running: string | null }
/** A leave in One that has not ended. `status` is One's word: Pending, Lead approved, Approved or Rejected. */
export interface OneOfficeLeave { id: number; email: string; type: string; from: string; to: string; half: 'am' | 'pm' | null; status: string }
export interface OneOffice { date: string; at: number; people: OneOfficePerson[]; leaves: OneOfficeLeave[] }
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
/** One's /api/connect/office/read answer. A row without what identifies it (an email, a leave's number, dates, status) is dropped, not completed. */
export function oneOfficeFrom(raw: unknown, date: string, at: number): OneOffice {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const list = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v : []).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  const email = (v: unknown) => (typeof v === 'string' && v.includes('@') ? v.trim().toLowerCase().slice(0, 200) : '');
  const n0 = (v: unknown) => Math.max(0, Math.round(num(v) ?? 0));
  return {
    date, at,
    people: list(r.people).slice(0, 2000).map((x) => ({
      email: email(x.email), firstIn: str(x.first_in, 30), leave: x.leave === 'day' ? 'day' as const : typeof x.leave === 'string' && x.leave ? 'half' as const : null, site: x.site === true,
      tasksOpen: n0(x.tasks_open), tasksDone: n0(x.tasks_done), minutes: n0(x.minutes), running: str(x.running, 200),
    })).filter((x) => x.email),
    leaves: list(r.leaves).slice(0, 5000).map((x) => ({
      id: num(x.id) ?? 0, email: email(x.email), type: str(x.type, 30) ?? '', from: isDay(x.from_date) ? x.from_date : '', to: isDay(x.to_date) ? x.to_date : '',
      half: x.half === 'First half' ? 'am' as const : x.half === 'Second half' ? 'pm' as const : null, status: str(x.status, 30) ?? '',
    })).filter((x) => x.id > 0 && x.email && x.from && x.to && x.to >= x.from && x.status),
  };
}

export class Refused extends OneError {
  readonly status: number;
  constructor(msg: string, status: number) { super(msg); this.status = status; }
}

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
    return { url: c.url, fingerprint: c.fingerprint, configured: this.configured(), waiting, failing, lastTest };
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
            if (st === 401 || (st === 403 && !said)) reject(new Refused('Dexterity One refused the token. Make a new one in One and paste its settings here.', st));
            else if (st >= 400 && st < 500) reject(new Refused(said ? `Dexterity One: ${said}` : `Dexterity One answered ${st}.`, st));
            else if (st !== 200) reject(new OneError(`Dexterity One answered ${st}.`));
            else if (json === null) reject(new OneError('Dexterity One sent something that is not JSON.'));
            else resolve(json);
          });
        });
        req.setTimeout(TIMEOUT_MS, () => req.destroy(new OneError('Dexterity One did not answer in time.')));
        req.on('error', (err) => reject(err instanceof OneError ? err : new OneError('Dexterity One could not be reached.')));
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
  async read(email: string, date: string): Promise<NibOneEntry[]> {
    const r = await this.post('/api/connect/dlog/read', { email, day: date }) as { entries?: unknown };
    return (Array.isArray(r?.entries) ? r.entries : []).slice(0, 200).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object').map((x) => ({
      id: num(x.id) ?? 0, job: str(x.job, 60), task: str(x.task, 200), description: str(x.description, 1000), planned: num(x.planned), actual: num(x.actual),
      fromConnect: x.source === 'connect' && typeof x.ref === 'string' && x.ref.startsWith('nib:'),
    }));
  }

  /**
   * A person's day in One (the bridge), read fresh. Two devices of one person asking within 30 s share one read;
   * a failed read is never answered from an older one. A One older than the bridge answers 404 for the path.
   */
  private dayCache = new Map<string, { at: number; day: NibOneDay }>();
  async person(email: string, date: string): Promise<NibOneDay> {
    const key = `${email.toLowerCase()}|${date}`;
    const now = this.h.now();
    const hit = this.dayCache.get(key);
    if (hit && now - hit.at < 30_000) return hit.day;
    this.dayCache.delete(key);
    let raw: unknown;
    try { raw = await this.post('/api/connect/person/read', { email, day: date }); } catch (err) {
      if (err instanceof Refused && err.status === 404 && !/no active person/i.test(err.message)) throw new OneError('This Dexterity One is older than the bridge. Update Dexterity One to see your day here.');
      throw err;
    }
    const day = oneDayFrom(raw, date, now);
    if (this.dayCache.size > 500) this.dayCache.clear();
    this.dayCache.set(key, { at: now, day });
    return day;
  }

  /** A leave or permission request, made in One as the person; One's rules decide and its answer is passed on as it is. */
  async apply(what: 'leave' | 'permission', email: string, body: Record<string, unknown>): Promise<number | null> {
    this.dayCache.clear();
    const r = await this.post(`/api/connect/${what}/apply`, { ...body, email }) as { id?: unknown };
    return num(r?.id);
  }
  /** Approve or reject as the person: One's rules say whether it is theirs to decide and what the request becomes. */
  async decide(what: 'leave' | 'permission', email: string, id: number, action: 'approve' | 'reject', note: string): Promise<void> {
    this.dayCache.clear();
    await this.post(`/api/connect/${what}/decide`, { email, id, action, ...(note ? { note } : {}) });
  }
  /** Cancel a leave in One as the person (their own, before the final decision; any, for the management). */
  async cancelLeave(email: string, id: number): Promise<void> {
    this.dayCache.clear();
    await this.post('/api/connect/leave/cancel', { email, id });
  }
  /** The whole office's day in One, in one read: attendance, task totals, and every leave that has not ended. Never cached. */
  async office(date: string): Promise<OneOffice> {
    const at = this.h.now();
    try { return oneOfficeFrom(await this.post('/api/connect/office/read', { day: date }), date, at); } catch (err) {
      if (err instanceof Refused && err.status === 404) throw new OneError('This Dexterity One is older than the bridge. Update Dexterity One.');
      throw err;
    }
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
      for (const r of due) {
        touched = true;
        const sheet = this.h.sheet(r.user_id, r.date);
        if (!sheet || !sheet.lines.length) { this.h.db.prepare('DELETE FROM one_queue WHERE user_id = ? AND date = ?').run(r.user_id, r.date); continue; }
        try {
          const ans = await this.post('/api/connect/dlog/write', { email: sheet.email, day: r.date, entries: sheet.lines }) as { results?: unknown };
          const results = (Array.isArray(ans?.results) ? ans.results : []).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
            .map((x) => ({ ref: String(x.ref ?? ''), id: num(x.id) ?? 0, status: (['created', 'updated', 'changed'] as const).find((s) => s === x.status) ?? 'updated', unassigned: x.unassigned === true }));
          this.h.db.prepare('DELETE FROM one_queue WHERE user_id = ? AND date = ?').run(r.user_id, r.date);
          this.h.saved(r.user_id, r.date, results);
        } catch (err) {
          const msg = err instanceof OneError ? err.message : 'Dexterity One could not be asked.';
          const tries = r.tries + 1;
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
            // One away: the rest would fail the same way; they wait their turn
            if (!(err instanceof Refused)) { this.h.db.prepare('UPDATE one_queue SET due_at = MAX(due_at, ?) WHERE failed = 0').run(now + wait); break; }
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
    if (op === 'admin.one.send') {
      this.h.db.prepare('UPDATE one_queue SET failed = 0, tries = 0, error = NULL').run();
      await this.run(true);
      return this.adminView();
    }
    return undefined;
  }
}
