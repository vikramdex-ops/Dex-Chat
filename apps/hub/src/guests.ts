// Guests: people from outside the company (consultants, client engineers) who join with an
// invite code. They are approved at once, see only the Spaces the invite names and the people
// in their conversations, and lose access automatically when their time is up.
//
// Access is held per conversation, as grants (guest_grants): each invite gives one grant for every
// Space or Direct conversation it covers, with its own end date and its own inviter. Ending a grant
// (by a person, or when its time is up) takes the guest out of that conversation and leaves the
// others alone; when the last one ends the guest is out of everything and signed out.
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
CREATE TABLE IF NOT EXISTS guest_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  conv_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  invite_id TEXT,
  invited_by TEXT,
  until INTEGER,
  created_at INTEGER NOT NULL,
  ended_at INTEGER,
  ended_by TEXT
);
CREATE INDEX IF NOT EXISTS guest_grants_user ON guest_grants (user_id, ended_at);
CREATE INDEX IF NOT EXISTS guest_grants_due ON guest_grants (ended_at, until);
CREATE TABLE IF NOT EXISTS guest_signed_out (device_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS guest_cutoffs (user_id TEXT PRIMARY KEY, device_ids TEXT NOT NULL, at INTEGER NOT NULL);
`;
/** In invite_id for access an administrator dated by hand (Extend, for a guest who had no invite). */
const BY_ADMIN = 'by-admin';

/** One guest's access to one conversation. Live while ended_at is null. */
interface GrantRow { id: string; user_id: string; conv_id: string; kind: 'space' | 'direct'; invite_id: string | null; invited_by: string | null; until: number | null; created_at: number; ended_at: number | null; ended_by: string | null }
type EndWhy = 'ended' | 'expired';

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
  /** Disconnect a guest whose access is over, and stop notifications to the devices they had. */
  private readonly cutOff: (userId: string, deviceIds: string[]) => void;
  /** Set by the hub: the office's master switch for guest invites outside the Control room (Control room ▸ Policies ▸ Guests). */
  invitesAllowed: () => boolean = () => false;
  /**
   * THE DEXTERITY ONE HOOK. Who may invite guests by their role in Dexterity One: Area lead, Team lead,
   * Project Engineer, Management. Nothing sets it yet: the One link (onelink.ts) carries no role today. When it
   * does, the hub sets this to answer true for a person whose One role is one of those four; until then an
   * administrator ticks "May invite guests" for them (Control room ▸ People & roles).
   */
  inviterFromOne: ((userId: string) => boolean) | null = null;
  private overdue: NodeJS.Immediate | null = null;

  constructor(store: Store, messaging: Messaging, cutOff: Guests['cutOff']) {
    this.store = store;
    this.db = store.db;
    this.messaging = messaging;
    this.cutOff = cutOff;
    this.db.exec(SCHEMA);
    // invites made from a Space (docs/SPACE-GUESTS.md)
    const cols = new Set((this.db.prepare('PRAGMA table_info(guest_invites)').all() as Array<{ name: string }>).map((c) => c.name));
    for (const col of ['created_in_space', 'guest_name', 'company', 'email', 'kind', 'direct_with']) if (!cols.has(col)) this.db.exec(`ALTER TABLE guest_invites ADD COLUMN ${col} TEXT`);
    if (!(this.db.prepare('PRAGMA table_info(guest_access)').all() as Array<{ name: string }>).some((c) => c.name === 'ended_at')) this.db.exec('ALTER TABLE guest_access ADD COLUMN ended_at INTEGER');
    this.migrateGrants();
    // someone from the office putting a guest into a conversation needs what inviting one needs, and it is a grant
    messaging.guestEntry = {
      error: (to, by, guestIds) => this.entryError(to, by, guestIds),
      done: (convId, kind, guestIds, by) => { for (const g of guestIds) this.entered(g, convId, kind, by.id); },
    };
    messaging.guestAllowed = (convId, userId) => this.allowedBack(convId, userId);
    // access ends on its date: a guest whose time in a conversation is up is refused there at once (messaging checks the
    // grants), and that refusal brings the ending forward instead of leaving it to the timer's next turn
    messaging.guestGrants = true;
    messaging.guestOverdue = () => {
      if (this.overdue) return;
      this.overdue = setImmediate(() => { this.overdue = null; try { this.tick(); } catch (err) { this.problem('guest access not ended on its date', err as Error); } });
    };
    messaging.onDeleted.push((convId) => this.withdrawFor(convId));
  }

  /**
   * Once per hub: guests from before access was held per conversation. One whose access is running gets a
   * grant for every conversation they are in, with the end date and inviter they had. One whose access had
   * ended or run out (no end date left, no device) was still listed in their conversations: they are taken out.
   */
  migrateGrants(): void {
    this.db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    if (this.db.prepare("SELECT 1 FROM meta WHERE key = 'guest_grants_migrated'").get()) return;
    const rows = this.db.prepare(`SELECT a.user_id, a.until, a.invite_id FROM guest_access a JOIN users u ON u.id = a.user_id WHERE u.role = 'guest'`).all() as Array<{ user_id: string; until: number | null; invite_id: string | null }>;
    const approved = new Set(this.store.devices().filter((d) => d.status === 'approved').map((d) => d.userId));
    const gone: Array<{ convId: string; userId: string }> = [];
    // all of it or none of it: a hub stopped half-way starts again from the beginning, never with some guests done
    this.db.exec('BEGIN');
    try {
      for (const r of rows) {
        if (this.db.prepare('SELECT 1 FROM guest_grants WHERE user_id = ?').get(r.user_id)) continue;
        if (r.until !== null) {
          const by = r.invite_id ? this.row(r.invite_id)?.created_by ?? null : null;
          for (const c of this.convsOf(r.user_id)) this.grant(r.user_id, c.id, c.kind, r.invite_id ?? BY_ADMIN, by, r.until);
        } else if (!approved.has(r.user_id)) {
          for (const c of this.convsOf(r.user_id)) {
            this.db.prepare('DELETE FROM conv_members WHERE conv_id = ? AND user_id = ?').run(c.id, r.user_id);
            gone.push({ convId: c.id, userId: r.user_id });
          }
          this.db.prepare('UPDATE guest_access SET ended_at = ? WHERE user_id = ?').run(Date.now(), r.user_id);
        }
      }
      this.db.prepare("INSERT INTO meta (key, value) VALUES ('guest_grants_migrated', '1') ON CONFLICT(key) DO NOTHING").run();
      this.db.exec('COMMIT');
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    // told once it is certain
    for (const g of gone) this.messaging.guestGone(g.convId, g.userId, g.userId, 'ended');
    for (const userId of new Set(gone.map((g) => g.userId))) this.store.audit(null, 'guest.removedAfterEnd', userId, null);
  }

  // ------------------------------------------------------------ grants
  /** The conversations someone is in (not the Office space, not deleted ones). */
  private convsOf(userId: string): Array<{ id: string; kind: 'space' | 'direct' }> {
    return this.db.prepare(`SELECT c.id, c.kind FROM conv_members m JOIN conversations c ON c.id = m.conv_id WHERE m.user_id = ? AND c.everyone = 0`).all(userId) as Array<{ id: string; kind: 'space' | 'direct' }>;
  }

  private live(userId: string): GrantRow[] {
    return this.db.prepare('SELECT * FROM guest_grants WHERE user_id = ? AND ended_at IS NULL ORDER BY created_at').all(userId) as unknown as GrantRow[];
  }

  private hadGrants(userId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM guest_grants WHERE user_id = ?').get(userId);
  }

  private grant(userId: string, convId: string, kind: 'space' | 'direct', inviteId: string | null, invitedBy: string | null, until: number | null): void {
    this.db.prepare('INSERT INTO guest_grants (id, user_id, conv_id, kind, invite_id, invited_by, until, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(ulid(), userId, convId, kind, inviteId, invitedBy, until, Date.now());
  }

  /** The latest of some end dates; null (no end date) when any has none. */
  private latest(rows: Array<{ until: number | null }>): number | null {
    return rows.some((r) => r.until === null) ? null : Math.max(...rows.map((r) => r.until as number));
  }

  /** guest_access keeps one line per guest for the Control room's list: how long their longest access runs. */
  private syncAccess(userId: string): void {
    const rows = this.live(userId);
    if (!rows.length && !this.db.prepare('SELECT 1 FROM guest_access WHERE user_id = ?').get(userId)) return;
    const newest = rows[rows.length - 1];
    this.db.prepare('INSERT INTO guest_access (user_id, until, invite_id) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET until = excluded.until, invite_id = COALESCE(excluded.invite_id, guest_access.invite_id)')
      .run(userId, rows.length ? this.latest(rows) : null, newest?.invite_id ?? null);
  }

  private mayManageGrant(me: PublicUser, g: GrantRow): boolean {
    if (me.role === 'owner' || me.role === 'admin') return true;
    if (me.role === 'guest' || me.role === 'bot') return false;
    if (g.invited_by === me.id) return true;
    if (g.kind !== 'space') return false;
    try { return this.messaging.moderates(g.conv_id, me); } catch { return false; }
  }

  /**
   * "May invite guests", the person's own standing whatever the conversation: an administrator of the office;
   * someone an administrator ticked (management, leads, project engineers); the head of a department or team
   * in the Directory; and, once Dexterity One says so, its leads, project engineers and management.
   */
  holdsInviteRight(me: PublicUser): boolean {
    if (me.role === 'guest' || me.role === 'bot') return false;
    if (me.role === 'owner' || me.role === 'admin') return true;
    if (!this.invitesAllowed()) return false;
    if (me.guestInviter === true || this.inviterFromOne?.(me.id) === true) return true;
    try { return !!this.db.prepare('SELECT 1 FROM departments WHERE head_id = ?').get(me.id); } catch { return false; }
  }

  /** Owner or admin of at least one group (they may invite to a one-to-one as well as to their groups). */
  private runsAGroup(userId: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM conv_members m JOIN conversations c ON c.id = m.conv_id
      WHERE m.user_id = ? AND c.kind = 'space' AND c.everyone = 0 AND c.deleted_at IS NULL AND (c.created_by = m.user_id OR m.moderator = 1)`).get(userId);
  }

  /**
   * Who may invite a guest (owner's ruling, 10 December 2026): administrators of the office; a group's owner
   * and admins, to that group and to a one-to-one; and people who hold "May invite guests". Nobody else, and
   * nobody but administrators while the office's switch is off. `to`: a Space's id, or 'direct'.
   */
  mayInvite(me: PublicUser, to: string): boolean {
    if (me.role === 'guest' || me.role === 'bot') return false;
    if (me.role === 'owner' || me.role === 'admin') return true;
    if (!this.invitesAllowed()) return false;
    if (this.holdsInviteRight(me)) return true;
    if (to === 'direct') return this.runsAGroup(me.id);
    try { return this.messaging.moderates(to, me); } catch { return false; }
  }

  private refusal(): string {
    return this.invitesAllowed()
      ? 'Guests are invited by the owner and admins of a group, team leads, project engineers, management and administrators. Ask one of them.'
      : 'Ask an administrator to invite the guest: the office has turned off guest invites outside the Control room.';
  }

  /** A guest whose access is over: every access they held has ended, or they were signed out for good. Only a new invite brings them back. */
  private isOver(userId: string): boolean {
    if (this.live(userId).length) return false;
    return this.hadGrants(userId) || this.endedAt(userId) !== null;
  }

  private endedAt(userId: string): number | null {
    return (this.db.prepare('SELECT ended_at FROM guest_access WHERE user_id = ?').get(userId) as { ended_at: number | null } | undefined)?.ended_at ?? null;
  }

  /**
   * The one check for every way someone from the office puts a guest into a conversation. `to`: a Space's id
   * (Add people), null (a Space being made, or a group conversation becoming one: they will own it), or
   * 'direct' (a Direct conversation they start). The reason when it may not happen.
   */
  private entryError(to: string | null, by: PublicUser, guestIds: string[]): string | null {
    if (by.role === 'guest' || by.role === 'bot') return 'Only people in the office can add guests.';
    // nobody, an administrator included, puts back a guest whose access has ended
    for (const g of guestIds) if (this.isOver(g)) return `${this.store.userById(g)?.displayName ?? 'That guest'}’s guest access has ended. Send them a new invite.`;
    if (by.role === 'owner' || by.role === 'admin') return null;
    if (to === null ? this.invitesAllowed() : this.mayInvite(by, to)) return null;
    return this.refusal();
  }

  /**
   * Someone from the office put a guest into a conversation: an access of its own, ending when the guest's
   * longest access does now, or on the date the Control room shows for them when they are in nothing yet.
   * Never one with no end: a guest with no date at all (made a guest by an administrator, with no invite)
   * gets no grant, and stays in the conversation the way they are in their others.
   */
  private entered(userId: string, convId: string, kind: 'space' | 'direct', by: string): void {
    this.db.prepare('UPDATE guest_grants SET kind = ? WHERE conv_id = ? AND ended_at IS NULL').run(kind, convId); // a group conversation that became a Space
    const rows = this.live(userId);
    const until = rows.length ? this.latest(rows) : this.until(userId);
    if (until !== null && !rows.some((g) => g.conv_id === convId)) {
      this.grant(userId, convId, kind, null, by, until);
      this.syncAccess(userId);
    }
    this.store.audit(by, 'guest.added', userId, { convId, kind });
  }

  /** Restoring a deleted Space: is this guest still to be in it? Not when their access to it has ended or run out since. */
  private allowedBack(convId: string, userId: string): boolean {
    if (this.live(userId).some((g) => g.conv_id === convId)) return true;
    return !this.hadGrants(userId) && this.store.devices().some((d) => d.userId === userId && d.status === 'approved');
  }

  /**
   * End some of a guest's grants. They leave each conversation that no other grant of theirs still covers, and
   * the Direct conversations they started with people they now share nothing with. When no grant is left they
   * are out of everything and signed out.
   */
  private endGrants(userId: string, rows: GrantRow[], actor: string | null, why: EndWhy): void {
    this.atomic(() => this.endSome(userId, rows, actor, why));
  }

  private inEnding = false;
  private afterEnding: Array<() => void> = [];
  /**
   * An ending is written whole or not at all: the grants, the memberships and the devices in one transaction. If
   * any of it fails nothing is marked ended, so the hub's timer finds the same access due and tries again. What
   * cannot be taken back (telling the conversations, closing connections) happens only once it is written.
   */
  private atomic(fn: () => void): void {
    if (this.inEnding) { fn(); return; }
    this.inEnding = true;
    this.afterEnding = [];
    this.db.exec('BEGIN');
    try { fn(); this.db.exec('COMMIT'); }
    catch (err) { this.afterEnding = []; try { this.db.exec('ROLLBACK'); } catch { /* nothing open */ } throw err; }
    finally { this.inEnding = false; }
    for (const f of this.afterEnding.splice(0)) { try { f(); } catch (err) { this.problem('after a guest access ended', err as Error); } }
  }

  /** Out of a conversation, inside an ending: the row now, the telling after. */
  private out(convId: string, userId: string, actor: string, why: EndWhy): void {
    if (this.messaging.takeOut(convId, userId)) this.afterEnding.push(() => this.messaging.guestGone(convId, userId, actor, why));
  }

  private endSome(userId: string, rows: GrantRow[], actor: string | null, why: EndWhy): void {
    const now = Date.now();
    for (const g of rows) this.db.prepare('UPDATE guest_grants SET ended_at = ?, ended_by = ? WHERE id = ? AND ended_at IS NULL').run(now, actor, g.id);
    const left = this.live(userId);
    // the last of an invited guest's access: out of everything. A guest who never came by an invite (made one by an
    // administrator) is only taken out of the conversations these grants covered, never signed out by them.
    if (!left.length && this.db.prepare(`SELECT 1 FROM guest_grants WHERE user_id = ? AND invite_id IS NOT NULL
      UNION SELECT 1 FROM guest_access WHERE user_id = ? AND invite_id IS NOT NULL`).get(userId, userId)) { this.endAll(userId, actor, why, rows[0]?.invited_by ?? null); return; }
    const covered = new Set(left.map((g) => g.conv_id));
    for (const g of rows) {
      if (covered.has(g.conv_id)) continue;
      covered.add(g.conv_id); // once per conversation
      this.out(g.conv_id, userId, actor ?? g.invited_by ?? userId, why);
    }
    const live = new Set(left.map((g) => g.conv_id));
    // a Direct the guest started stands on the conversations they share with those people
    const shared = new Set((this.db.prepare(`SELECT DISTINCT b.user_id FROM conv_members a JOIN conv_members b ON b.conv_id = a.conv_id JOIN conversations c ON c.id = a.conv_id
      WHERE a.user_id = ? AND b.user_id != ? AND (c.kind = 'space' OR a.conv_id IN (SELECT conv_id FROM guest_grants WHERE user_id = ? AND ended_at IS NULL))`).all(userId, userId, userId) as Array<{ user_id: string }>).map((r) => r.user_id));
    for (const c of this.convsOf(userId)) {
      if (c.kind !== 'direct' || live.has(c.id)) continue;
      const others = this.messaging.members(c.id).filter((u) => u !== userId);
      if (!others.length || others.some((u) => !shared.has(u))) this.out(c.id, userId, actor ?? userId, why);
    }
    this.syncAccess(userId);
    this.store.audit(actor, why === 'expired' ? 'guest.accessExpired' : 'guest.accessEnded', userId, { conversations: [...new Set(rows.map((g) => g.conv_id))] });
  }

  /** A guest's access is over altogether: out of every conversation, devices signed out, notifications stopped. */
  private endAll(userId: string, actor: string | null, why: EndWhy, inviter: string | null = null): void {
    this.atomic(() => this.endEverything(userId, actor, why, inviter));
  }

  private endEverything(userId: string, actor: string | null, why: EndWhy, inviter: string | null): void {
    this.db.prepare('UPDATE guest_grants SET ended_at = ?, ended_by = ? WHERE user_id = ? AND ended_at IS NULL').run(Date.now(), actor, userId);
    for (const c of this.convsOf(userId)) this.out(c.id, userId, actor ?? inviter ?? userId, why);
    this.db.prepare('INSERT INTO guest_access (user_id, until, ended_at) VALUES (?, NULL, ?) ON CONFLICT(user_id) DO UPDATE SET until = NULL, ended_at = excluded.ended_at').run(userId, Date.now());
    const devices = this.store.devices().filter((x) => x.userId === userId && x.status === 'approved');
    for (const d of devices) {
      this.store.setDeviceStatus(d.id, 'revoked', actor);
      // signed out because the access ended (it may return with a new invite), unlike a device an administrator removed
      this.db.prepare('INSERT OR IGNORE INTO guest_signed_out (device_id) VALUES (?)').run(d.id);
    }
    this.store.audit(actor, why === 'expired' ? 'guest.expired' : 'guest.ended', userId, null);
    const all = this.store.devices().filter((x) => x.userId === userId).map((x) => x.id);
    // connections closed, notifications stopped: owed from the moment the ending is written (the same transaction), and
    // struck off only once done, so a failure or a hub that stops in between is made good at the timer's next turn
    this.db.prepare('INSERT INTO guest_cutoffs (user_id, device_ids, at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET device_ids = excluded.device_ids, at = excluded.at').run(userId, JSON.stringify(all), Date.now());
    this.afterEnding.push(() => this.onEnded(userId));
    this.afterEnding.push(() => this.cutOffOwed(userId));
  }
  /** Set by the hub: a guest's access is over altogether (they come off the meetings still to come). */
  onEnded: (userId: string) => void = () => {};

  /** Close an ended guest's connections and drop their push and missed-notification rows; kept owing until it has worked. */
  private cutOffOwed(userId: string): void {
    const r = this.db.prepare('SELECT device_ids FROM guest_cutoffs WHERE user_id = ?').get(userId) as { device_ids: string } | undefined;
    if (!r) return;
    // back in meanwhile on a new invite: there is nothing to cut off any more
    if (this.live(userId).length) { this.db.prepare('DELETE FROM guest_cutoffs WHERE user_id = ?').run(userId); return; }
    let ids: string[] = [];
    try { ids = (JSON.parse(r.device_ids) as unknown[]).filter((x): x is string => typeof x === 'string'); } catch { /* none named */ }
    this.cutOff(userId, ids);
    this.db.prepare('DELETE FROM guest_cutoffs WHERE user_id = ?').run(userId);
  }

  /** A Space was deleted: its open invites are withdrawn for good (restoring the Space does not bring them back). */
  private withdrawFor(convId: string): void {
    const rows = this.db.prepare('SELECT * FROM guest_invites WHERE revoked = 0').all() as unknown as InviteRow[];
    for (const r of rows) {
      const spaces = this.ids(r.space_ids);
      if (!spaces.includes(convId) || !this.open(r)) continue;
      const rest = spaces.filter((s) => s !== convId);
      // an invite to several Spaces keeps the others
      if (rest.length) this.db.prepare('UPDATE guest_invites SET space_ids = ? WHERE id = ?').run(JSON.stringify(rest), r.id);
      else this.db.prepare('UPDATE guest_invites SET revoked = 1 WHERE id = ?').run(r.id);
      this.store.audit(null, 'guest.inviteRevoked', r.id, { because: 'space deleted', convId });
    }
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
  check(code: string, from?: string, userId?: string | null): { invite: GuestInvite } | { error: string } {
    // codes are not to be guessed: an address gets a few tries, right or wrong
    if (from !== undefined && !this.rate.take(`code:${from}`, CODES_PER_10_MIN, Date.now(), 600_000)) return { error: 'Too many invite codes were tried from this network. Try again in 10 minutes.' };
    const r = this.checked(code);
    if ('error' in r || !userId) return r;
    // someone whose access was ended comes back only on an invite made after that, not on a code that was still lying about
    const ended = this.isOver(userId) ? this.endedAt(userId) : null;
    if (ended !== null && r.invite.createdAt < ended) return { error: 'That invite was made before your guest access ended. Ask for a new one.' };
    return r;
  }

  private checked(code: string): { invite: GuestInvite } | { error: string } {
    const r = this.db.prepare('SELECT * FROM guest_invites WHERE code_hash = ?').get(hash(code)) as InviteRow | undefined;
    if (!r) return { error: 'That invite code is not valid. Check it with the person who sent it.' };
    if (r.revoked) return { error: 'That invite was withdrawn.' };
    if (r.expires_at < Date.now()) return { error: 'That invite has expired. Ask for a new one.' };
    if (r.uses >= r.max_uses) return { error: 'That invite has already been used.' };
    return { invite: this.view(r) };
  }

  /**
   * Called when a guest registers with a valid invite (a new guest, or one who was here before). The invite
   * gives what it names and nothing else: a grant for each of its Spaces, or for a Direct conversation with
   * each of the people it names, each ending when this invite's days are up. Access they hold from other
   * invites is left as it is.
   */
  admit(userId: string, invite: GuestInvite, namesake: string | null = null): void {
    this.db.prepare('UPDATE guest_invites SET uses = uses + 1 WHERE id = ?').run(invite.id);
    const until = Date.now() + invite.accessDays * DAY;
    // access to a conversation that was ended after this invite was made is not given again by it; nor to a new
    // device giving the name of a guest it was ended for (it may well be them)
    const barred = (convId: string) => [userId, namesake].some((u) => u && !!this.db.prepare('SELECT 1 FROM guest_grants WHERE user_id = ? AND conv_id = ? AND ended_at IS NOT NULL AND ended_at >= ?').get(u, convId, invite.createdAt));
    for (const sid of invite.spaceIds) {
      if (barred(sid)) continue;
      // a Space is told who invited them
      try { this.messaging.admitGuest(sid, userId, invite.createdBy); } catch { /* not possible now */ }
      if (this.messaging.isMember(sid, userId)) this.grant(userId, sid, 'space', invite.id, invite.createdBy, until); // not a deleted Space
    }
    // a one-to-one invite: a Direct conversation with each of the people it names who are still here
    const staff = new Set(this.store.activeUsers().filter((u) => u.role !== 'guest' && u.role !== 'bot').map((u) => u.id));
    for (const uid of invite.directWith ?? []) {
      if (!staff.has(uid)) continue;
      try {
        const id = this.messaging.ensureDirect(userId, uid);
        if (barred(id)) continue;
        this.messaging.guestBack(id, userId); // back in, when an earlier access to it had ended
        this.grant(userId, id, 'direct', invite.id, invite.createdBy, until);
      } catch { /* not possible now */ }
    }
    this.syncAccess(userId);
    // an invite that put them in nothing (its Space is gone): the date still stands, and the timer keeps it
    if (!this.live(userId).length) this.db.prepare('INSERT INTO guest_access (user_id, until, invite_id) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET until = excluded.until, invite_id = excluded.invite_id').run(userId, until, invite.id);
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

  /** May this person know of that one? Everyone in the office may; a guest, of those they share a conversation with. */
  sees(viewer: PublicUser, id: string): boolean {
    return viewer.role !== 'guest' || viewer.id === id
      || !!this.db.prepare('SELECT 1 FROM conv_members a JOIN conv_members b ON a.conv_id = b.conv_id WHERE a.user_id = ? AND b.user_id = ? LIMIT 1').get(viewer.id, id);
  }

  /**
   * A guest was made a member of the office: nothing of their guest access is left, dates and endings included, so
   * no old date ever signs them out. Should they be made a guest again, they start as someone without an invite does.
   */
  becameStaff(userId: string, actor: string | null): void {
    const held = this.live(userId);
    for (const t of ['guest_grants', 'guest_access', 'guest_cutoffs']) this.db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(userId);
    this.store.audit(actor, 'guest.becameMember', userId, { conversations: [...new Set(held.map((g) => g.conv_id))] });
  }

  /** Called on the hub's timer (every few seconds): each access whose time is up ends now, whether or not the guest is signed in. */
  tick(now = Date.now()): void {
    const due = this.db.prepare('SELECT * FROM guest_grants WHERE ended_at IS NULL AND until IS NOT NULL AND until < ? AND user_id IN (SELECT id FROM users WHERE role = ?) ORDER BY user_id').all(now, 'guest') as unknown as GrantRow[];
    const byUser = new Map<string, GrantRow[]>();
    for (const g of due) byUser.set(g.user_id, [...(byUser.get(g.user_id) ?? []), g]);
    for (const [userId, rows] of byUser) {
      // one guest's trouble does not hold up everyone after them
      try { this.endGrants(userId, rows, null, 'expired'); } catch (err) { this.problem(`guest access not ended for ${userId}`, err as Error); }
    }
    // someone who is no longer a guest (made a member before their access was closed with it)
    for (const r of this.db.prepare(`SELECT DISTINCT g.user_id FROM guest_grants g JOIN users u ON u.id = g.user_id WHERE g.ended_at IS NULL AND u.role != 'guest'`).all() as Array<{ user_id: string }>) this.becameStaff(r.user_id, null);
    // a guest in no conversation has only the date the Control room shows: when it passes they are signed out all the same
    const dated = this.db.prepare(`SELECT a.user_id FROM guest_access a JOIN users u ON u.id = a.user_id WHERE u.role = 'guest' AND a.until IS NOT NULL AND a.until < ?
      AND NOT EXISTS (SELECT 1 FROM guest_grants g WHERE g.user_id = a.user_id AND g.ended_at IS NULL)`).all(now) as Array<{ user_id: string }>;
    for (const r of dated) {
      try { this.endAll(r.user_id, null, 'expired'); } catch (err) { this.problem(`guest access not ended for ${r.user_id}`, err as Error); }
    }
    // an ending whose last step (connections, notifications) did not go through
    for (const r of this.db.prepare('SELECT user_id, at FROM guest_cutoffs').all() as Array<{ user_id: string; at: number }>) {
      try { this.cutOffOwed(r.user_id); } catch (err) {
        this.problem(`ended guest ${r.user_id} not cut off yet`, err as Error);
        // their devices are revoked whatever happens here (nothing is sent to a revoked device); after a day it is left at that
        if (now - r.at > DAY) this.db.prepare('DELETE FROM guest_cutoffs WHERE user_id = ?').run(r.user_id);
      }
    }
  }
  /** Set by the hub: its log. */
  problem: (what: string, err: Error) => void = () => {};

  /**
   * This device may come back in with a new invite: a guest's device that was signed out because their access
   * ended. Not one an administrator removed or declined.
   */
  mayReturn(deviceId: string): boolean {
    const d = this.store.device(deviceId);
    return !!d && d.status === 'revoked' && this.store.userById(d.userId)?.role === 'guest' && !!this.db.prepare('SELECT 1 FROM guest_signed_out WHERE device_id = ?').get(deviceId);
  }
  /** It did. */
  cameBack(deviceId: string): void { this.db.prepare('DELETE FROM guest_signed_out WHERE device_id = ?').run(deviceId); }
  /** An administrator removed this device: whatever signed it out before, it does not come back. */
  deviceRemoved(deviceId: string): void { this.db.prepare('DELETE FROM guest_signed_out WHERE device_id = ?').run(deviceId); }
  /** A guest who still has access, with a device an administrator removed (not one signed out because access ended, nor one they removed themselves). */
  adminRemoved(userId: string): boolean {
    if (this.store.userById(userId)?.role !== 'guest' || !this.live(userId).length) return false;
    return !!this.db.prepare(`SELECT 1 FROM devices WHERE user_id = ? AND status = 'revoked' AND decided_by IS NOT NULL AND decided_by != user_id
      AND id NOT IN (SELECT device_id FROM guest_signed_out)`).get(userId);
  }

  /**
   * Invite a guest to one Space, from that Space (docs/SPACE-GUESTS.md). An administrator always may;
   * the Space's creator and moderators may when the office allows it (Control room ▸ Policies ▸
   * Guests). One guest, for 7, 30 or 90 days; the code can be used for two weeks.
   */
  inviteToSpace(me: PublicUser, d: Record<string, unknown>): Ops['guests.inviteToSpace']['res'] {
    if (me.role === 'guest' || me.role === 'bot') throw new GuestError('Only people in the office can invite guests.');
    const convId = typeof d.convId === 'string' ? d.convId : '';
    const c = this.messaging.memberConv(convId, me.id) as { id: string; kind: string; everyone: number; archived: number };
    if (c.kind !== 'space' || c.everyone) throw new GuestError('Guests can be invited to Spaces other than Office.');
    if (c.archived) throw new GuestError('This Space is archived. Restore it before inviting anyone.');
    if (!this.mayInvite(me, convId)) throw new GuestError(this.refusal());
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
  inviteDirect(me: PublicUser, d: Record<string, unknown>): Ops['guests.inviteDirect']['res'] {
    if (me.role === 'guest' || me.role === 'bot') throw new GuestError('Only people in the office can invite guests.');
    const admin = me.role === 'owner' || me.role === 'admin';
    if (!this.mayInvite(me, 'direct')) throw new GuestError(this.refusal());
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

  /** Each guest with the access that puts them here: `pick` chooses which of their grants count (this Space's, or my one-to-ones). */
  private roster(me: PublicUser, invites: InviteRow[], guestIds: string[], canInvite: boolean, pick: (g: GrantRow) => boolean): GuestRoster {
    const admin = me.role === 'owner' || me.role === 'admin';
    return {
      invites: invites.filter((r) => this.open(r)).map((r) => this.view(r)),
      guests: guestIds.map((userId) => {
        const rows = this.live(userId).filter(pick);
        // a guest from before invites (made one by an administrator) has no grant: an administrator ends their access
        if (!rows.length) return { userId, until: this.until(userId), invitedBy: null, inviteId: null, canEnd: admin && !this.hadGrants(userId) };
        const until = this.latest(rows);
        const shown = rows.find((g) => g.until === until) ?? rows[0];
        return { userId, until, invitedBy: shown.invited_by, inviteId: shown.invite_id, canEnd: rows.some((g) => this.mayManageGrant(me, g)) };
      }),
      canInvite,
    };
  }

  /** The ops anyone in the office may call (each checks who is asking). */
  staffOp(op: string, me: PublicUser, d: Record<string, unknown>): unknown {
    if (me.role === 'guest' || me.role === 'bot') throw new GuestError('Only people in the office can do that.');
    const admin = me.role === 'owner' || me.role === 'admin';
    switch (op) {
      case 'guests.inviteToSpace': return this.inviteToSpace(me, d);
      case 'guests.inviteDirect': return this.inviteDirect(me, d);
      case 'guests.can': return { direct: this.mayInvite(me, 'direct'), anySpace: this.holdsInviteRight(me) } satisfies Ops['guests.can']['res'];

      case 'guests.forConv': {
        const convId = typeof d.convId === 'string' ? d.convId : '';
        const c = this.messaging.memberConv(convId, me.id) as { kind: string; everyone: number; archived: number };
        const people = new Map(this.store.activeUsers().map((u) => [u.id, u] as const));
        const guests = this.messaging.members(convId).filter((u) => people.get(u)?.role === 'guest');
        const invites = c.kind === 'space' ? this.db.prepare('SELECT * FROM guest_invites WHERE created_in_space = ? ORDER BY created_at DESC LIMIT 100').all(convId) as unknown as InviteRow[] : [];
        const canInvite = c.kind === 'space' && !c.everyone && !c.archived && this.mayInvite(me, convId);
        return this.roster(me, invites, guests, canInvite, (g) => g.conv_id === convId) satisfies Ops['guests.forConv']['res'];
      }

      case 'guests.mine': {
        const invites = this.db.prepare('SELECT * FROM guest_invites WHERE created_by = ? AND direct_with IS NOT NULL ORDER BY created_at DESC LIMIT 100').all(me.id) as unknown as InviteRow[];
        const active = new Set(this.store.activeUsers().filter((u) => u.role === 'guest').map((u) => u.id));
        const guests = (this.db.prepare(`SELECT DISTINCT user_id FROM guest_grants WHERE invited_by = ? AND kind = 'direct' AND ended_at IS NULL`).all(me.id) as Array<{ user_id: string }>)
          .map((r) => r.user_id).filter((u) => active.has(u));
        return this.roster(me, invites, guests, this.mayInvite(me, 'direct'), (g) => g.kind === 'direct' && g.invited_by === me.id) satisfies Ops['guests.mine']['res'];
      }

      case 'guests.revokeInvite': {
        const r = this.row(String(d.id ?? ''));
        if (!r || !this.mayManage(me, r)) throw new GuestError('Invite not found.');
        this.db.prepare('UPDATE guest_invites SET revoked = 1 WHERE id = ?').run(r.id);
        this.store.audit(me.id, 'guest.inviteRevoked', r.id, null);
        return { ok: true } satisfies Ops['guests.revokeInvite']['res'];
      }

      case 'guests.end': {
        // one access ends, not the guest: the one to this conversation (convId), or my one-to-ones with them (direct).
        // An app from before this sends neither: every access the caller may end, ends.
        const u = typeof d.userId === 'string' ? this.store.userById(d.userId) : null;
        if (!u || u.role !== 'guest') throw new GuestError('Guest not found.');
        let rows = this.live(u.id);
        if (typeof d.convId === 'string') rows = rows.filter((g) => g.conv_id === d.convId);
        else if (d.direct === true) rows = rows.filter((g) => g.kind === 'direct' && (admin || g.invited_by === me.id));
        rows = rows.filter((g) => this.mayManageGrant(me, g));
        if (!rows.length) {
          if (!admin || this.hadGrants(u.id)) throw new GuestError('Guest not found.');
          this.endAll(u.id, me.id, 'ended'); // a guest with no invite behind them: all of it, by an administrator
        } else this.endGrants(u.id, rows, me.id, 'ended');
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
        // every access they hold now runs that much longer; one that has ended is not brought back
        const now = Date.now();
        const rows = this.live(u.id);
        const shown = this.until(u.id);
        if (!rows.length && this.hadGrants(u.id)) throw new GuestError('This guest’s access has ended. Send them a new invite.');
        if (!rows.length) for (const c of this.convsOf(u.id)) this.grant(u.id, c.id, c.kind, BY_ADMIN, me.id, Math.max(now, this.until(u.id) ?? now) + days * DAY);
        for (const g of rows) if (g.until !== null) this.db.prepare('UPDATE guest_grants SET until = ? WHERE id = ?').run(Math.max(now, g.until) + days * DAY, g.id);
        this.syncAccess(u.id);
        let until = this.until(u.id);
        if (!this.live(u.id).length) {
          // in no conversation at all: the date is kept, the timer signs them out on it, and it is the end of any conversation they are put in
          until = Math.max(now, shown ?? now) + days * DAY;
          this.db.prepare('INSERT INTO guest_access (user_id, until) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET until = excluded.until').run(u.id, until);
        }
        this.store.audit(me.id, 'guest.extended', u.id, { days });
        return { until: until ?? now + days * DAY };
      }

      case 'admin.guests.end': {
        const u = typeof d.userId === 'string' ? this.store.userById(d.userId) : null;
        if (!u || u.role !== 'guest') throw new GuestError('Guest not found.');
        this.endAll(u.id, me.id, 'ended'); // from the Control room: all of the guest's access
        return { ok: true };
      }
    }
    return undefined;
  }
}
