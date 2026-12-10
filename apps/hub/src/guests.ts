// Guests: people from outside the company (consultants, client engineers) who join with an
// invite code. They are approved at once, see only the Spaces the invite names and the people
// in their conversations, and lose access automatically when their time is up.
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ulid } from '@dex/core';
import type { GuestInvite, GuestRoster, Ops, PublicUser } from '@dex/core';
import { RateWindow } from '@dex/core/botnet';
import { GUEST_NAME_LIMIT, SPACE_GUEST_DAYS, SPACE_INVITE_VALID_DAYS } from '@dex/core/spaceguests';
import type { Store } from './store.ts';
import type { Messaging } from './messaging.ts';

export class GuestError extends Error {}

/** An address someone could write to: one @, a dot in the domain, nothing that breaks a mail link. */
const EMAIL_RE = /^[^\s@<>(),;:"'\\]+@[^\s@<>(),;:"'\\]+\.[^\s@<>(),;:"'\\.]{2,}$/;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS guest_invites (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  hint TEXT NOT NULL,
  space_ids TEXT NOT NULL,
  access_days INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  uses INTEGER NOT NULL DEFAULT 0,
  max_uses INTEGER NOT NULL,
  note TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS guest_access (
  user_id TEXT PRIMARY KEY,
  until INTEGER,
  invite_id TEXT
);
`;

interface InviteRow { id: string; code_hash: string; hint: string; space_ids: string; access_days: number; expires_at: number; uses: number; max_uses: number; note: string | null; created_by: string; created_at: number; revoked: number; email?: string | null; kind?: string | null; direct_with?: string | null; created_in_space: string | null; guest_name: string | null; company: string | null }

const DAY = 86400_000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const hash = (code: string) => crypto.createHash('sha256').update(code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');

function newCode(): string {
  const bytes = crypto.randomBytes(10);
  let s = '';
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return `DEX-${s.slice(0, 5)}-${s.slice(5)}`;
}

/** Invites one person may make in an hour, and invite codes one address may try in ten minutes. */
export const INVITES_PER_HOUR = 20;
export const CODES_PER_10_MIN = 20;

export class Guests {
  private readonly rate = new RateWindow();
  private readonly db: DatabaseSync;
  private readonly store: Store;
  private readonly messaging: Messaging;
  /** Disconnect and forget a user's devices (expiry or ending access). */
  private readonly cutOff: (userId: string) => void;

  constructor(store: Store, messaging: Messaging, cutOff: Guests['cutOff']) {
    this.store = store;
    this.db = store.db;
    this.messaging = messaging;
    this.cutOff = cutOff;
    this.db.exec(SCHEMA);
    // invites made from a Space (docs/SPACE-GUESTS.md)
    const cols = new Set((this.db.prepare('PRAGMA table_info(guest_invites)').all() as Array<{ name: string }>).map((c) => c.name));
    for (const col of ['created_in_space', 'guest_name', 'company', 'email', 'kind', 'direct_with']) if (!cols.has(col)) this.db.exec(`ALTER TABLE guest_invites ADD COLUMN ${col} TEXT`);
    // a deleted Space's invites that nobody has used yet are ended (withdrawn, not erased); restoring the Space does not reopen them
    messaging.deletedExtras.push((convId, by) => {
      const ended = this.db.prepare('UPDATE guest_invites SET revoked = 1 WHERE created_in_space = ? AND revoked = 0 AND uses < max_uses').run(convId).changes;
      if (ended) this.store.audit(by, 'guest.inviteRevoked', null, { space: convId, ended: Number(ended), reason: 'space deleted' });
    });
  }

  private view(r: InviteRow): GuestInvite {
    let spaceIds: string[] = [];
    try { spaceIds = JSON.parse(r.space_ids) as string[]; } catch { /* none */ }
    return { id: r.id, hint: r.hint, spaceIds, accessDays: r.access_days, expiresAt: r.expires_at, uses: r.uses, maxUses: r.max_uses, note: r.note, createdBy: r.created_by, createdAt: r.created_at, revoked: !!r.revoked, createdInSpace: r.created_in_space, guestName: r.guest_name, company: r.company,
      email: r.email ?? null, kind: r.kind === 'client' ? 'client' : r.kind === 'guest' ? 'guest' : null, ...(r.direct_with ? { directWith: this.ids(r.direct_with) } : {}) };
  }

  private ids(raw: string | null | undefined): string[] {
    try { const v = JSON.parse(raw ?? '[]') as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; }
  }

  private row(id: string): InviteRow | undefined {
    return this.db.prepare('SELECT * FROM guest_invites WHERE id = ?').get(id) as InviteRow | undefined;
  }

  /** Still usable: not withdrawn, not used up, not past its date. */
  private open(r: InviteRow, now = Date.now()): boolean {
    return !r.revoked && r.uses < r.max_uses && r.expires_at >= now;
  }

  /** A usable invite for this code, or a reason it cannot be used. */
  check(code: string, from?: string): { invite: GuestInvite } | { error: string } {
    // codes are not to be guessed: an address gets a few tries, right or wrong
    if (from !== undefined && !this.rate.take(`code:${from}`, CODES_PER_10_MIN, Date.now(), 600_000)) return { error: 'Too many invite codes were tried from this network. Try again in 10 minutes.' };
    const r = this.db.prepare('SELECT * FROM guest_invites WHERE code_hash = ?').get(hash(code)) as InviteRow | undefined;
    if (!r) return { error: 'That invite code is not valid. Check it with the person who sent it.' };
    if (r.revoked) return { error: 'That invite was withdrawn.' };
    if (r.expires_at < Date.now()) return { error: 'That invite has expired. Ask for a new one.' };
    if (r.uses >= r.max_uses) return { error: 'That invite has already been used.' };
    // an invite leads into its Spaces: when every one of them has been deleted there is nowhere for it to lead
    const spaces = this.ids(r.space_ids);
    if (spaces.length && spaces.every((id) => this.spaceGone(id))) return { error: 'That invite was for a group that has been deleted. Ask for a new one.' };
    return { invite: this.view(r) };
  }

  private spaceGone(convId: string): boolean {
    const c = this.db.prepare('SELECT deleted_at FROM conversations WHERE id = ?').get(convId) as { deleted_at: number | null } | undefined;
    return !c || c.deleted_at !== null;
  }

  /** Called when a new guest registers with a valid invite. */
  admit(userId: string, invite: GuestInvite): void {
    this.db.prepare('UPDATE guest_invites SET uses = uses + 1 WHERE id = ?').run(invite.id);
    const until = Date.now() + invite.accessDays * DAY;
    this.db.prepare('INSERT INTO guest_access (user_id, until, invite_id) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET until = excluded.until, invite_id = excluded.invite_id').run(userId, until, invite.id);
    for (const sid of invite.spaceIds) {
      // a Space is told who invited them; anything else is joined quietly, as before
      try { this.messaging.admitGuest(sid, userId, invite.createdBy); this.messaging.ensureMember(sid, userId); } catch { /* Space was deleted */ }
    }
    // a one-to-one invite: a Direct conversation with each of the people it names who are still here
    const staff = new Set(this.store.activeUsers().filter((u) => u.role !== 'guest' && u.role !== 'bot').map((u) => u.id));
    for (const uid of invite.directWith ?? []) {
      if (staff.has(uid)) try { this.messaging.ensureDirect(userId, uid); } catch { /* not possible now */ }
    }
    // the badge people see beside the guest's name: GUEST or CLIENT, and their company
    if (invite.kind || invite.company) this.store.setGuestDetails(userId, invite.kind === 'client' ? 'client' : 'guest', invite.company ?? null);
    this.store.audit(null, 'guest.joined', userId, { invite: invite.hint, until });
  }

  until(userId: string): number | null {
    return (this.db.prepare('SELECT until FROM guest_access WHERE user_id = ?').get(userId) as { until: number | null } | undefined)?.until ?? null;
  }

  /** Who a guest may see: people they share a conversation with. */
  visibleTo(viewer: PublicUser, all: PublicUser[]): PublicUser[] {
    if (viewer.role !== 'guest') return all;
    const ids = new Set((this.db.prepare(`SELECT DISTINCT b.user_id FROM conv_members a JOIN conv_members b ON a.conv_id = b.conv_id WHERE a.user_id = ?`).all(viewer.id) as Array<{ user_id: string }>).map((r) => r.user_id));
    ids.add(viewer.id);
    return all.filter((u) => ids.has(u.id));
  }

  /** End access for guests whose time is up. */
  tick(now = Date.now()): void {
    const due = this.db.prepare('SELECT user_id FROM guest_access WHERE until IS NOT NULL AND until < ?').all(now) as Array<{ user_id: string }>;
    for (const g of due) {
      this.db.prepare('UPDATE guest_access SET until = NULL WHERE user_id = ?').run(g.user_id);
      this.end(g.user_id, null, 'guest.expired');
    }
  }

  private end(userId: string, actor: string | null, action: string): void {
    for (const d of this.store.devices().filter((x) => x.userId === userId && x.status === 'approved')) this.store.setDeviceStatus(d.id, 'revoked', actor);
    this.store.audit(actor, action, userId, null);
    this.cutOff(userId);
  }

  /**
   * Invite a guest to one Space, from that Space (docs/SPACE-GUESTS.md). An administrator always may;
   * the Space's creator and moderators may when the office allows it (Control room ▸ Policies ▸
   * Guests). One guest, for 7, 30 or 90 days; the code can be used for two weeks.
   */
  inviteToSpace(me: PublicUser, d: Record<string, unknown>, allowed: boolean): Ops['guests.inviteToSpace']['res'] {
    if (me.role === 'guest' || me.role === 'bot') throw new GuestError('Only people in the office can invite guests.');
    const convId = typeof d.convId === 'string' ? d.convId : '';
    const c = this.messaging.memberConv(convId, me.id) as { id: string; kind: string; everyone: number; archived: number };
    if (c.kind !== 'space' || c.everyone) throw new GuestError('Guests can be invited to Spaces other than Office.');
    if (c.archived) throw new GuestError('This Space is archived. Restore it before inviting anyone.');
    const admin = me.role === 'owner' || me.role === 'admin';
    if (!admin && !(allowed && this.messaging.moderates(convId, me))) {
      throw new GuestError(allowed ? 'Only the person who created this Space, its moderators or an administrator can invite guests to it.' : 'Ask an administrator to invite guests: the office has turned off guest invites from Spaces.');
    }
    return this.make(me, d, { spaceIds: [convId], space: convId, directWith: null });
  }

  /** What every invite for one named guest carries, checked: name, company, email, badge, days, note. */
  private make(me: PublicUser, d: Record<string, unknown>, to: { spaceIds: string[]; space: string | null; directWith: string[] | null }): Ops['guests.inviteToSpace']['res'] {
    const text = (v: unknown, label: string) => {
      if (v !== undefined && v !== null && typeof v !== 'string') throw new GuestError(`${label} must be text.`);
      // no line breaks or control characters: these go into an invitation and a mail link
      return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '';
    };
    const name = text(d.name, 'The name').slice(0, GUEST_NAME_LIMIT);
    if (!name) throw new GuestError('Write the guest’s name.');
    const company = text(d.company, 'The company').slice(0, GUEST_NAME_LIMIT) || null;
    const email = text(d.email, 'The email address') || null;
    if (email && (email.length > 254 || !EMAIL_RE.test(email))) throw new GuestError('That email address does not look right.');
    if (d.kind !== undefined && d.kind !== 'guest' && d.kind !== 'client') throw new GuestError('Choose Guest or Client.');
    const kind = d.kind === 'client' ? 'client' : 'guest';
    if (!(SPACE_GUEST_DAYS as readonly number[]).includes(d.days as number)) throw new GuestError(`Choose ${SPACE_GUEST_DAYS.join(', ')} days.`);
    const accessDays = d.days as number;
    const note = text(d.note, 'The note').slice(0, 120) || null;
    if (!this.rate.take(`invite:${me.id}`, INVITES_PER_HOUR, Date.now(), 3600_000)) throw new GuestError('You made several guest invites just now. Wait a while before making more.');
    const code = newCode();
    const id = ulid();
    const now = Date.now();
    this.db.prepare(`INSERT INTO guest_invites (id, code_hash, hint, space_ids, access_days, expires_at, max_uses, note, created_by, created_at, created_in_space, guest_name, company, email, kind, direct_with) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, hash(code), code.slice(-4), JSON.stringify(to.spaceIds), accessDays, now + SPACE_INVITE_VALID_DAYS * DAY, note, me.id, now, to.space, name, company, email, kind, to.directWith ? JSON.stringify(to.directWith) : null);
    this.store.audit(me.id, 'guest.invite', null, { hint: code.slice(-4), spaces: to.spaceIds.length, accessDays, uses: 1, ...(to.space ? { fromSpace: to.space } : {}), ...(to.directWith ? { directWith: to.directWith.length } : {}) });
    return { ...this.view(this.row(id)!), code, outside: null } satisfies Ops['guests.inviteToSpace']['res'];
  }

  /**
   * Invite a guest to a one-to-one with chosen people in the office: no Space. An administrator
   * chooses anyone; others (when the office allows guest invites outside the Control room) must be
   * one of the people chosen. The guest sees only those people.
   */
  inviteDirect(me: PublicUser, d: Record<string, unknown>, allowed: boolean): Ops['guests.inviteDirect']['res'] {
    if (me.role === 'guest' || me.role === 'bot') throw new GuestError('Only people in the office can invite guests.');
    const admin = me.role === 'owner' || me.role === 'admin';
    if (!admin && !allowed) throw new GuestError('Ask an administrator to invite guests: the office has turned off guest invites from Spaces.');
    if (!Array.isArray(d.userIds)) throw new GuestError('Choose who the guest will talk to.');
    const staff = new Map(this.store.activeUsers().filter((u) => u.role !== 'guest' && u.role !== 'bot').map((u) => [u.id, u] as const));
    const ids = [...new Set(d.userIds.filter((x): x is string => typeof x === 'string'))];
    if (!ids.length) throw new GuestError('Choose who the guest will talk to.');
    if (ids.length > 10) throw new GuestError('Choose up to 10 people. For more, invite the guest to a Space.');
    if (ids.some((u) => !staff.has(u))) throw new GuestError('A guest can be put in touch with people in the office only.');
    if (!admin && !ids.includes(me.id)) throw new GuestError('Include yourself: you can invite a guest to talk to you, and colleagues you choose as well.');
    return this.make(me, d, { spaceIds: [], space: null, directWith: ids });
  }

  private mayManage(me: PublicUser, r: InviteRow | undefined): boolean {
    if (me.role === 'owner' || me.role === 'admin') return true;
    if (!r || me.role === 'guest' || me.role === 'bot') return false;
    if (r.created_by === me.id) return true;
    if (!r.created_in_space) return false;
    try { return this.messaging.moderates(r.created_in_space, me); } catch { return false; }
  }

  private roster(me: PublicUser, invites: InviteRow[], guestIds: string[], canInvite: boolean): GuestRoster {
    const access = (id: string) => this.db.prepare('SELECT until, invite_id FROM guest_access WHERE user_id = ?').get(id) as { until: number | null; invite_id: string | null } | undefined;
    return {
      invites: invites.filter((r) => this.open(r)).map((r) => this.view(r)),
      guests: guestIds.map((userId) => {
        const a = access(userId);
        const inv = a?.invite_id ? this.row(a.invite_id) : undefined;
        return { userId, until: a?.until ?? null, invitedBy: inv?.created_by ?? null, inviteId: inv?.id ?? null, canEnd: this.mayManage(me, inv) };
      }),
      canInvite,
    };
  }

  /** The ops anyone in the office may call (each checks who is asking). `allowed`: the office lets Space admins invite guests. */
  staffOp(op: string, me: PublicUser, d: Record<string, unknown>, allowed: boolean): unknown {
    if (me.role === 'guest' || me.role === 'bot') throw new GuestError('Only people in the office can do that.');
    const admin = me.role === 'owner' || me.role === 'admin';
    switch (op) {
      case 'guests.inviteToSpace': return this.inviteToSpace(me, d, allowed);
      case 'guests.inviteDirect': return this.inviteDirect(me, d, allowed);

      case 'guests.forConv': {
        const convId = typeof d.convId === 'string' ? d.convId : '';
        const c = this.messaging.memberConv(convId, me.id) as { kind: string; everyone: number; archived: number };
        const people = new Map(this.store.activeUsers().map((u) => [u.id, u] as const));
        const guests = this.messaging.members(convId).filter((u) => people.get(u)?.role === 'guest');
        const invites = c.kind === 'space' ? this.db.prepare('SELECT * FROM guest_invites WHERE created_in_space = ? ORDER BY created_at DESC LIMIT 100').all(convId) as unknown as InviteRow[] : [];
        const canInvite = c.kind === 'space' && !c.everyone && !c.archived && (admin || (allowed && this.messaging.moderates(convId, me)));
        return this.roster(me, invites, guests, canInvite) satisfies Ops['guests.forConv']['res'];
      }

      case 'guests.mine': {
        const invites = this.db.prepare('SELECT * FROM guest_invites WHERE created_by = ? AND direct_with IS NOT NULL ORDER BY created_at DESC LIMIT 100').all(me.id) as unknown as InviteRow[];
        const active = new Set(this.store.activeUsers().filter((u) => u.role === 'guest').map((u) => u.id));
        const guests = (this.db.prepare(`SELECT a.user_id FROM guest_access a JOIN guest_invites i ON i.id = a.invite_id WHERE i.created_by = ? AND i.direct_with IS NOT NULL`).all(me.id) as Array<{ user_id: string }>)
          .map((r) => r.user_id).filter((u) => active.has(u));
        return this.roster(me, invites, guests, admin || allowed) satisfies Ops['guests.mine']['res'];
      }

      case 'guests.revokeInvite': {
        const r = this.row(String(d.id ?? ''));
        if (!r || !this.mayManage(me, r)) throw new GuestError('Invite not found.');
        this.db.prepare('UPDATE guest_invites SET revoked = 1 WHERE id = ?').run(r.id);
        this.store.audit(me.id, 'guest.inviteRevoked', r.id, null);
        return { ok: true } satisfies Ops['guests.revokeInvite']['res'];
      }

      case 'guests.end': {
        const u = typeof d.userId === 'string' ? this.store.userById(d.userId) : null;
        const a = u ? this.db.prepare('SELECT invite_id FROM guest_access WHERE user_id = ?').get(u.id) as { invite_id: string | null } | undefined : undefined;
        if (!u || u.role !== 'guest' || !this.mayManage(me, a?.invite_id ? this.row(a.invite_id) : undefined)) throw new GuestError('Guest not found.');
        this.db.prepare('UPDATE guest_access SET until = NULL WHERE user_id = ?').run(u.id);
        this.end(u.id, me.id, 'guest.ended');
        return { ok: true } satisfies Ops['guests.end']['res'];
      }
    }
    return undefined;
  }

  handle(op: string, me: PublicUser, d: Record<string, unknown>): unknown {
    if (me.role !== 'owner' && me.role !== 'admin') throw new GuestError('Only administrators can do that.');
    switch (op) {
      case 'admin.guests.invites':
        return (this.db.prepare('SELECT * FROM guest_invites ORDER BY created_at DESC LIMIT 200').all() as unknown as InviteRow[]).map((r) => this.view(r)) satisfies Ops['admin.guests.invites']['res'];

      case 'admin.guests.invite': {
        const spaceIds = Array.isArray(d.spaceIds) ? [...new Set(d.spaceIds.filter((x): x is string => typeof x === 'string'))] : [];
        if (!spaceIds.length) throw new GuestError('Choose at least one Space the guest can use.');
        for (const sid of spaceIds) {
          const c = this.messaging.memberConv(sid, me.id) as { kind: string; everyone: number };
          if (c.kind !== 'space' || c.everyone) throw new GuestError('Guests can be invited to Spaces other than Office.');
        }
        const int = (v: unknown, lo: number, hi: number, label: string) => {
          if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) throw new GuestError(`${label} must be between ${lo} and ${hi}.`);
          return v;
        };
        const accessDays = int(d.accessDays, 1, 365, 'Access');
        const validDays = int(d.validDays, 1, 30, 'The code');
        const uses = int(d.uses, 1, 50, 'Number of guests');
        if (!this.rate.take(`invite:${me.id}`, INVITES_PER_HOUR, Date.now(), 3600_000)) throw new GuestError('You made several guest invites just now. Wait a while before making more.');
        const code = newCode();
        const id = ulid();
        const note = typeof d.note === 'string' ? d.note.trim().slice(0, 120) || null : null;
        this.db.prepare(`INSERT INTO guest_invites (id, code_hash, hint, space_ids, access_days, expires_at, max_uses, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(id, hash(code), code.slice(-4), JSON.stringify(spaceIds), accessDays, Date.now() + validDays * DAY, uses, note, me.id, Date.now());
        this.store.audit(me.id, 'guest.invite', null, { hint: code.slice(-4), spaces: spaceIds.length, accessDays, uses });
        const r = this.db.prepare('SELECT * FROM guest_invites WHERE id = ?').get(id) as unknown as InviteRow;
        return { ...this.view(r), code, outside: null } satisfies Ops['admin.guests.invite']['res'];
      }

      case 'admin.guests.revokeInvite': {
        if (!this.db.prepare('UPDATE guest_invites SET revoked = 1 WHERE id = ?').run(String(d.id)).changes) throw new GuestError('Invite not found.');
        this.store.audit(me.id, 'guest.inviteRevoked', String(d.id), null);
        return { ok: true };
      }

      case 'admin.guests.list': {
        const guests = this.store.activeUsers().filter((u) => u.role === 'guest');
        return guests.map((user) => ({ user, until: this.until(user.id) })) satisfies Ops['admin.guests.list']['res'];
      }

      case 'admin.guests.extend': {
        const u = typeof d.userId === 'string' ? this.store.userById(d.userId) : null;
        if (!u || u.role !== 'guest') throw new GuestError('Guest not found.');
        const days = typeof d.days === 'number' && Number.isInteger(d.days) && d.days >= 1 && d.days <= 365 ? d.days : 0;
        if (!days) throw new GuestError('Extend by 1 to 365 days.');
        const until = Math.max(Date.now(), this.until(u.id) ?? Date.now()) + days * DAY;
        this.db.prepare('INSERT INTO guest_access (user_id, until) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET until = excluded.until').run(u.id, until);
        this.store.audit(me.id, 'guest.extended', u.id, { days });
        return { until };
      }

      case 'admin.guests.end': {
        const u = typeof d.userId === 'string' ? this.store.userById(d.userId) : null;
        if (!u || u.role !== 'guest') throw new GuestError('Guest not found.');
        this.db.prepare('UPDATE guest_access SET until = NULL WHERE user_id = ?').run(u.id);
        this.end(u.id, me.id, 'guest.ended');
        return { ok: true };
      }
    }
    return undefined;
  }
}
