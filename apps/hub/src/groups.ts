// Groups beyond the basics (docs/GROUPS.md): the links bar under a group's header, templates and copies
// of a group, the groups with a project number, closed groups found by name and asked to join, the
// Control room's list of every group, archive suggestions for quiet groups, and each person's own
// notification keywords. Every rule is checked here; the apps only hide what would be refused.
//
// Nothing here erases: a removed link or template is hidden (removed_at), a request is answered and
// kept, a suggestion is answered and kept. Guests get no list and no tool from this file.
import type { DatabaseSync } from 'node:sqlite';
import { cleanProject, ulid } from '@dex/core';
import { isSealed } from '@dex/core/e2e';
import { BUILT_IN_TEMPLATES, MAX_LINKS, cleanKeywords, linkKind } from '@dex/core/groups';
import type { EventName, Conversation, FindableGroup, GroupDirectoryRow, GroupLink, GroupSuggestion, GroupTemplate, JoinRequest, OfficePolicy, Ops, PublicUser } from '@dex/core';
import { MsgError } from './messaging.ts';
import type { ConvRow, Messaging } from './messaging.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS conv_links (
  id TEXT PRIMARY KEY, conv_id TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, kind TEXT NOT NULL,
  guests INTEGER NOT NULL DEFAULT 0, created_by TEXT NOT NULL, created_at INTEGER NOT NULL,
  removed_at INTEGER, removed_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_conv_links_conv ON conv_links(conv_id, removed_at);
CREATE TABLE IF NOT EXISTS group_templates (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', data TEXT NOT NULL,
  created_by TEXT NOT NULL, created_at INTEGER NOT NULL, removed_at INTEGER, removed_by TEXT
);
CREATE TABLE IF NOT EXISTS join_requests (
  id TEXT PRIMARY KEY, conv_id TEXT NOT NULL, user_id TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open', decided_by TEXT, decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_join_requests_conv ON join_requests(conv_id, status);
CREATE TABLE IF NOT EXISTS group_suggestions (
  id TEXT PRIMARY KEY, conv_id TEXT NOT NULL, user_id TEXT NOT NULL, kind TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
  by_id TEXT, since INTEGER, created_at INTEGER NOT NULL, done_at INTEGER, outcome TEXT
);
CREATE INDEX IF NOT EXISTS idx_group_suggestions_user ON group_suggestions(user_id, done_at);
CREATE TABLE IF NOT EXISTS notify_keywords (user_id TEXT PRIMARY KEY, words TEXT NOT NULL);
`;

const DAY = 86400_000;
/** The quiet-group check runs at most this often. */
const TICK_EVERY = 3600_000;

interface LinkRow { id: string; conv_id: string; title: string; url: string; kind: GroupLink['kind']; guests: number; created_by: string; created_at: number }
interface TemplateRow { id: string; name: string; description: string; data: string; created_by: string; created_at: number }
interface RequestRow { id: string; conv_id: string; user_id: string; note: string; created_at: number; status: string }
interface SuggestionRow { id: string; conv_id: string; user_id: string; kind: 'quiet' | 'nudge'; note: string; by_id: string | null; since: number | null; created_at: number }

type Rules = Pick<GroupTemplate, 'private' | 'postPolicy' | 'addPolicy' | 'mentionPolicy' | 'pinPolicy' | 'linkPolicy' | 'findable'>;

export interface GroupsDeps {
  db: DatabaseSync;
  messaging: Messaging;
  users: () => PublicUser[];
  deliver: (userIds: string[], name: EventName, data: (uid: string) => unknown) => void;
  policy: () => OfficePolicy;
  now?: () => number;
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const staffOnly = (me: PublicUser) => { if (me.role === 'guest' || me.role === 'bot') throw new MsgError('Only people from the office can do that.'); };
const isAdmin = (me: PublicUser) => me.role === 'owner' || me.role === 'admin';
const pol = (v: unknown): 'everyone' | 'moderators' => (v === 'moderators' ? 'moderators' : 'everyone');

export class Groups {
  private readonly d: GroupsDeps;
  private readonly db: DatabaseSync;
  private readonly m: Messaging;
  private lastTick = 0;

  constructor(d: GroupsDeps) {
    this.d = d;
    this.db = d.db;
    this.m = d.messaging;
    this.db.exec(SCHEMA);
    // the links bar comes with the conversation, as each person may see it
    this.m.convExtras.push((convId, kind, viewer) => (kind === 'space' ? { links: this.linksFor(convId, this.isGuest(viewer)) } : {}));
  }

  private now(): number { return this.d.now?.() ?? Date.now(); }
  private user(id: string): PublicUser | undefined { return this.d.users().find((u) => u.id === id); }
  private isGuest(id: string): boolean { return this.user(id)?.role === 'guest'; }

  /** A Space the person is in now (refused otherwise, as the messaging ops refuse it). */
  private space(convId: unknown, me: PublicUser): ConvRow {
    const c = this.m.memberConv(String(convId ?? ''), me.id);
    if (c.kind !== 'space') throw new MsgError('Only groups have this.');
    if (c.deleted_at) throw new MsgError('This group was deleted.');
    return c;
  }

  private moderators(c: ConvRow): string[] {
    return this.m.members(c.id).filter((id) => { const u = this.user(id); return !!u && this.m.moderatesRow(c, u); });
  }

  private deskChanged(userIds: string[]): void {
    if (userIds.length) this.d.deliver([...new Set(userIds)], 'group.desk.changed', () => ({ at: this.now() }));
  }

  // ------------------------------------------------------------------ links bar
  linksFor(convId: string, guest: boolean): GroupLink[] {
    const rows = this.db.prepare(`SELECT * FROM conv_links WHERE conv_id = ? AND removed_at IS NULL ${guest ? 'AND guests = 1' : ''} ORDER BY created_at, id`).all(convId) as unknown as LinkRow[];
    return rows.map((r) => ({ id: r.id, title: r.title, url: r.url, kind: r.kind, guests: !!r.guests, createdBy: r.created_by, createdAt: r.created_at }));
  }

  private linkRights(c: ConvRow, me: PublicUser): void {
    staffOnly(me);
    if (c.archived) throw new MsgError('This group is archived. Restore it before changing its links.');
    if (c.link_policy !== 'everyone' && !this.m.moderatesRow(c, me)) throw new MsgError('Only the owner and admins change the links of this group.');
  }

  private linkFields(d: Record<string, unknown>, partial: boolean): { title?: string; url?: string; kind?: GroupLink['kind'] } {
    const out: { title?: string; url?: string; kind?: GroupLink['kind'] } = {};
    if (!partial || d.title !== undefined) {
      out.title = clean(d.title, 60);
      if (!out.title) throw new MsgError('Give the link a name.');
    }
    if (!partial || d.url !== undefined) {
      const url = typeof d.url === 'string' ? d.url.trim().slice(0, 1000) : '';
      const kind = linkKind(url);
      if (!kind) throw new MsgError('A link is a web address (https://…), a share path (\\\\server\\share\\…) or a dexconnect:// link.');
      out.url = url;
      out.kind = kind;
    }
    return out;
  }

  private addLink(c: ConvRow, by: string, l: { title: string; url: string; kind: GroupLink['kind']; guests: boolean }, at = this.now()): void {
    this.db.prepare('INSERT INTO conv_links (id, conv_id, title, url, kind, guests, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(ulid(), c.id, l.title, l.url, l.kind, l.guests ? 1 : 0, by, at);
  }

  // ------------------------------------------------------------------ templates
  private templateRules(c: ConvRow): Rules {
    return { private: !!c.private, postPolicy: pol(c.post_policy), addPolicy: pol(c.add_policy), mentionPolicy: pol(c.mention_policy), pinPolicy: pol(c.pin_policy), linkPolicy: c.link_policy === 'everyone' ? 'everyone' : 'moderators', findable: !!c.findable };
  }

  /** Text of a pinned message as a starter note: names written out, nothing that pings anyone again. */
  private noteText(body: string): string {
    const names = new Map(this.d.users().map((u) => [u.id, u.displayName] as const));
    return body.replace(/<@all>/g, '@everyone').replace(/<@([0-9A-Z]{26})>/g, (_x, id: string) => `@${names.get(id) ?? 'someone'}`)
      .replace(/<#([0-9A-Z]{26})>/g, (_x, id: string) => `#${this.m.convRow(id)?.name ?? 'Space'}`).slice(0, 2000);
  }

  /** The texts of a group's pinned messages, oldest first (encrypted, deleted and side-track messages are left out). */
  private pinnedTexts(convId: string, max: number): string[] {
    const rows = this.db.prepare('SELECT body FROM messages WHERE conv_id = ? AND pinned = 1 AND deleted = 0 AND parent_id IS NULL AND system IS NULL ORDER BY id LIMIT 50').all(convId) as Array<{ body: string }>;
    return rows.filter((r) => r.body && !isSealed(r.body)).map((r) => this.noteText(r.body)).filter(Boolean).slice(0, max);
  }

  private templateView(r: TemplateRow, me: PublicUser): GroupTemplate | null {
    try {
      const data = JSON.parse(r.data) as Partial<GroupTemplate>;
      return {
        id: r.id, name: r.name, description: r.description, builtIn: false, createdBy: r.created_by, createdAt: r.created_at,
        private: !!data.private, postPolicy: pol(data.postPolicy), addPolicy: pol(data.addPolicy), mentionPolicy: pol(data.mentionPolicy), pinPolicy: pol(data.pinPolicy),
        linkPolicy: data.linkPolicy === 'everyone' ? 'everyone' : 'moderators', findable: !!data.findable,
        starter: Array.isArray(data.starter) ? data.starter.filter((x): x is string => typeof x === 'string').slice(0, 5) : [],
        links: Array.isArray(data.links) ? data.links.filter((l) => l && typeof l.title === 'string' && typeof l.url === 'string' && linkKind(l.url)).slice(0, MAX_LINKS).map((l) => ({ title: l.title, url: l.url, guests: !!l.guests })) : [],
        project: !!data.project, canRemove: r.created_by === me.id || isAdmin(me),
      };
    } catch { return null; }
  }

  private templates(me: PublicUser): GroupTemplate[] {
    const rows = this.db.prepare('SELECT * FROM group_templates WHERE removed_at IS NULL ORDER BY name COLLATE NOCASE').all() as unknown as TemplateRow[];
    return [...BUILT_IN_TEMPLATES, ...rows.map((r) => this.templateView(r, me)).filter((t): t is GroupTemplate => !!t)];
  }

  /** A new group's rules, links and pinned notes (a template's, or a group's being copied). */
  private furnish(me: PublicUser, convId: string, rules: Rules, links: Array<{ title: string; url: string; guests: boolean }>, notes: string[]): void {
    this.m.setRules(convId, rules);
    const c = this.m.convRow(convId)!;
    const at = this.now();
    links.slice(0, MAX_LINKS).forEach((l, i) => { const kind = linkKind(l.url); if (kind && clean(l.title, 60)) this.addLink(c, me.id, { title: clean(l.title, 60), url: l.url, kind, guests: !!l.guests }, at + i); });
    notes.forEach((text, i) => { if (text.trim()) this.m.pinNote(me, convId, text, `starter-${convId}-${i}`); });
    this.m.pushConvTo(convId);
  }

  // ------------------------------------------------------------------ join requests
  private requestView(r: RequestRow): JoinRequest {
    return { id: r.id, convId: r.conv_id, convName: this.m.convRow(r.conv_id)?.name ?? 'Group', userId: r.user_id, note: r.note, createdAt: r.created_at };
  }

  // ------------------------------------------------------------------ suggestions
  private lastActivity(convId: string): number | null {
    return (this.db.prepare('SELECT MAX(created_at) AS t FROM messages WHERE conv_id = ? AND system IS NULL').get(convId) as { t: number | null }).t;
  }

  /** An owner from the office who is still in the group, or null. */
  private ownerOf(c: ConvRow): string | null {
    const u = this.user(c.created_by);
    return u && u.role !== 'guest' && u.role !== 'bot' && this.m.isMember(c.id, u.id) ? u.id : null;
  }

  /**
   * The quiet-group check (Control room ▸ Policies): an owner whose group had no message for the set number of days
   * gets one Desk item. Answered "Keep it", the group is not asked about again for another quiet period. Nothing is
   * archived here. Runs at most once an hour unless `force`.
   */
  quietTick(force = false): number {
    const now = this.now();
    if (!force && now - this.lastTick < TICK_EVERY) return 0;
    this.lastTick = now;
    const p = this.d.policy();
    if (p.quietGroupArchive !== true) return 0;
    const days = Math.max(30, Math.min(730, Math.round(p.quietGroupDays ?? 90)));
    const cutoff = now - days * DAY;
    const rows = this.db.prepare(`SELECT c.*, (SELECT MAX(m.created_at) FROM messages m WHERE m.conv_id = c.id AND m.system IS NULL) AS last_at FROM conversations c
      WHERE c.kind = 'space' AND c.everyone = 0 AND c.archived = 0 AND c.deleted_at IS NULL`).all() as unknown as Array<ConvRow & { last_at: number | null }>;
    const told: string[] = [];
    for (const c of rows) {
      const last = c.last_at ?? c.created_at;
      if (last > cutoff) continue;
      const open = this.db.prepare("SELECT 1 FROM group_suggestions WHERE conv_id = ? AND kind = 'quiet' AND (done_at IS NULL OR (outcome = 'kept' AND done_at > ?))").get(c.id, cutoff);
      if (open) continue;
      const owner = this.ownerOf(c);
      if (!owner) continue;
      this.db.prepare("INSERT INTO group_suggestions (id, conv_id, user_id, kind, since, created_at) VALUES (?, ?, ?, 'quiet', ?, ?)").run(ulid(), c.id, owner, last, now);
      told.push(owner);
    }
    this.deskChanged(told);
    return told.length;
  }

  // ------------------------------------------------------------------ keywords (Preferences ▸ Notifications)
  keywordsOf(userId: string): string[] {
    const r = this.db.prepare('SELECT words FROM notify_keywords WHERE user_id = ?').get(userId) as { words: string } | undefined;
    try { return r ? cleanKeywords(JSON.parse(r.words)) : []; } catch { return []; }
  }

  // ------------------------------------------------------------------ operations
  handle(op: string, me: PublicUser, d: Record<string, unknown>): unknown {
    switch (op) {
      case 'notify.keywords.get':
        return { words: this.keywordsOf(me.id) } satisfies Ops['notify.keywords.get']['res'];

      case 'notify.keywords.set': {
        const words = cleanKeywords(d.words);
        this.db.prepare('INSERT INTO notify_keywords (user_id, words) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET words = excluded.words').run(me.id, JSON.stringify(words));
        return { words } satisfies Ops['notify.keywords.set']['res'];
      }

      case 'group.links.add': {
        const c = this.space(d.convId, me);
        this.linkRights(c, me);
        const n = (this.db.prepare('SELECT COUNT(*) AS n FROM conv_links WHERE conv_id = ? AND removed_at IS NULL').get(c.id) as { n: number }).n;
        if (n >= MAX_LINKS) throw new MsgError(`A group can have up to ${MAX_LINKS} links. Remove one first.`);
        const f = this.linkFields(d, false);
        this.addLink(c, me.id, { title: f.title!, url: f.url!, kind: f.kind!, guests: d.guests === true });
        this.m.pushConvTo(c.id);
        return this.m.viewOf(c.id, me.id)! satisfies Ops['group.links.add']['res'];
      }

      case 'group.links.update':
      case 'group.links.remove': {
        const c = this.space(d.convId, me);
        this.linkRights(c, me);
        const link = this.db.prepare('SELECT * FROM conv_links WHERE id = ? AND conv_id = ? AND removed_at IS NULL').get(String(d.linkId ?? ''), c.id) as LinkRow | undefined;
        if (!link) throw new MsgError('That link is no longer there.');
        if (op === 'group.links.remove') {
          // hidden, never erased
          this.db.prepare('UPDATE conv_links SET removed_at = ?, removed_by = ? WHERE id = ?').run(this.now(), me.id, link.id);
        } else {
          const f = this.linkFields(d, true);
          this.db.prepare('UPDATE conv_links SET title = ?, url = ?, kind = ?, guests = ? WHERE id = ?')
            .run(f.title ?? link.title, f.url ?? link.url, f.kind ?? link.kind, typeof d.guests === 'boolean' ? (d.guests ? 1 : 0) : link.guests, link.id);
        }
        this.m.pushConvTo(c.id);
        return this.m.viewOf(c.id, me.id)! satisfies Ops['group.links.remove']['res'];
      }

      case 'group.templates.list':
        if (me.role === 'guest' || me.role === 'bot') return [] satisfies Ops['group.templates.list']['res'];
        return this.templates(me) satisfies Ops['group.templates.list']['res'];

      case 'group.templates.save': {
        staffOnly(me);
        const c = this.space(d.convId, me);
        if (c.everyone) throw new MsgError('The Office space cannot be a template.');
        if (!this.m.moderatesRow(c, me)) throw new MsgError('Only the owner and admins of this group save it as a template.');
        const name = clean(d.name, 60);
        if (!name) throw new MsgError('Give the template a name.');
        if (this.templates(me).some((t) => t.name.toLowerCase() === name.toLowerCase())) throw new MsgError('A template with that name already exists.');
        const live = this.db.prepare('SELECT COUNT(*) AS n FROM group_templates WHERE removed_at IS NULL').get() as { n: number };
        if (live.n >= 50) throw new MsgError('The office has 50 templates. Remove one first.');
        const data: Partial<GroupTemplate> = {
          ...this.templateRules(c),
          starter: this.pinnedTexts(c.id, 5),
          links: this.linksFor(c.id, false).map((l) => ({ title: l.title, url: l.url, guests: l.guests })),
          project: !!c.project,
        };
        const id = ulid();
        this.db.prepare('INSERT INTO group_templates (id, name, description, data, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, name, clean(d.description, 200), JSON.stringify(data), me.id, this.now());
        const row = this.db.prepare('SELECT * FROM group_templates WHERE id = ?').get(id) as unknown as TemplateRow;
        return this.templateView(row, me)! satisfies Ops['group.templates.save']['res'];
      }

      case 'group.templates.remove': {
        staffOnly(me);
        const r = this.db.prepare('SELECT * FROM group_templates WHERE id = ? AND removed_at IS NULL').get(String(d.id ?? '')) as TemplateRow | undefined;
        if (!r) throw new MsgError(String(d.id ?? '').startsWith('builtin:') ? 'The templates the app comes with stay.' : 'That template is no longer there.');
        if (r.created_by !== me.id && !isAdmin(me)) throw new MsgError('Only whoever saved the template, or an administrator, removes it.');
        this.db.prepare('UPDATE group_templates SET removed_at = ?, removed_by = ? WHERE id = ?').run(this.now(), me.id, r.id);
        return { ok: true } satisfies Ops['group.templates.remove']['res'];
      }

      case 'group.create': {
        staffOnly(me);
        const t = this.templates(me).find((x) => x.id === d.template);
        if (!t) throw new MsgError('That template is no longer there. Choose another.');
        const conv = this.m.handle('conv.create', me, {
          kind: 'space', name: d.name, topic: d.topic, members: d.members, project: d.project === undefined ? null : d.project,
          private: typeof d.private === 'boolean' ? d.private : t.private,
        }) as Conversation;
        const priv = typeof d.private === 'boolean' ? d.private : t.private;
        this.furnish(me, conv.id, { ...t, private: priv }, t.links, t.starter);
        return this.m.viewOf(conv.id, me.id)! satisfies Ops['group.create']['res'];
      }

      case 'group.duplicate': {
        staffOnly(me);
        const src = this.space(d.convId, me);
        if (src.everyone) throw new MsgError('The Office space cannot be copied.');
        if (!this.m.moderatesRow(src, me)) throw new MsgError('Only the owner and admins of this group make a copy of it.');
        // people from the office only, and only when asked: never guests, never integrations
        const members = d.withMembers === true ? this.m.members(src.id).filter((id) => { const u = this.user(id); return !!u && u.role !== 'guest' && u.role !== 'bot' && id !== me.id; }) : [];
        const conv = this.m.handle('conv.create', me, {
          kind: 'space', name: d.name, topic: d.topic === undefined ? src.topic : d.topic, members, private: !!src.private,
          project: d.project === undefined ? src.project ?? null : d.project,
        }) as Conversation;
        this.furnish(me, conv.id, this.templateRules(src), this.linksFor(src.id, false).map((l) => ({ title: l.title, url: l.url, guests: l.guests })), this.pinnedTexts(src.id, 10));
        return this.m.viewOf(conv.id, me.id)! satisfies Ops['group.duplicate']['res'];
      }

      case 'group.forProject': {
        if (me.role === 'guest' || me.role === 'bot') return { groups: [], people: [] } satisfies Ops['group.forProject']['res'];
        const p = cleanProject(d.project);
        if (!p.ok || !p.project) return { groups: [], people: [] };
        // groups the person may know of: theirs, open ones, and closed ones that may be found by name
        const rows = this.db.prepare(`SELECT c.* FROM conversations c WHERE c.kind = 'space' AND c.deleted_at IS NULL AND c.project = ? COLLATE NOCASE
          AND (c.private = 0 OR c.findable = 1 OR EXISTS (SELECT 1 FROM conv_members m WHERE m.conv_id = c.id AND m.user_id = ?)) ORDER BY c.created_at`).all(p.project, me.id) as unknown as ConvRow[];
        const people = new Set<string>();
        const groups = rows.map((c) => {
          const joined = this.m.isMember(c.id, me.id);
          // the people of a closed group are named only to someone in it
          if (joined || !c.private) for (const id of this.m.members(c.id)) { const u = this.user(id); if (u && u.role !== 'guest' && u.role !== 'bot' && id !== me.id) people.add(id); }
          return { id: c.id, name: c.name ?? 'Group', joined, private: !!c.private };
        });
        return { groups, people: [...people] } satisfies Ops['group.forProject']['res'];
      }

      case 'group.findable': {
        if (me.role === 'guest' || me.role === 'bot') return [] satisfies Ops['group.findable']['res'];
        const rows = this.db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM conv_members x WHERE x.conv_id = c.id) AS n,
            EXISTS (SELECT 1 FROM join_requests r WHERE r.conv_id = c.id AND r.user_id = ? AND r.status = 'open') AS asked
          FROM conversations c WHERE c.kind = 'space' AND c.private = 1 AND c.findable = 1 AND c.archived = 0 AND c.deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM conv_members m WHERE m.conv_id = c.id AND m.user_id = ?) ORDER BY c.name COLLATE NOCASE`).all(me.id, me.id) as unknown as Array<ConvRow & { n: number; asked: number }>;
        return rows.map((c): FindableGroup => ({ id: c.id, name: c.name ?? 'Group', project: c.project ?? null, ownerId: c.created_by, members: c.n, asked: !!c.asked })) satisfies Ops['group.findable']['res'];
      }

      case 'group.join.ask': {
        staffOnly(me);
        const c = this.m.convRow(String(d.convId ?? ''));
        if (!c || c.kind !== 'space' || c.deleted_at || !c.private || !c.findable || c.archived) throw new MsgError('Group not found.');
        if (this.m.isMember(c.id, me.id)) throw new MsgError('You are already in this group.');
        if (this.db.prepare("SELECT 1 FROM join_requests WHERE conv_id = ? AND user_id = ? AND status = 'open'").get(c.id, me.id)) throw new MsgError('You have asked already. Its owner and admins will answer.');
        this.db.prepare('INSERT INTO join_requests (id, conv_id, user_id, note, created_at) VALUES (?, ?, ?, ?, ?)').run(ulid(), c.id, me.id, clean(d.note, 200), this.now());
        this.deskChanged(this.moderators(c));
        return { ok: true } satisfies Ops['group.join.ask']['res'];
      }

      case 'group.join.withdraw': {
        const r = this.db.prepare("SELECT * FROM join_requests WHERE conv_id = ? AND user_id = ? AND status = 'open'").get(String(d.convId ?? ''), me.id) as RequestRow | undefined;
        if (!r) throw new MsgError('There is no open request to take back.');
        this.db.prepare("UPDATE join_requests SET status = 'withdrawn', decided_by = ?, decided_at = ? WHERE id = ?").run(me.id, this.now(), r.id);
        const c = this.m.convRow(r.conv_id);
        if (c) this.deskChanged(this.moderators(c));
        return { ok: true } satisfies Ops['group.join.withdraw']['res'];
      }

      case 'group.join.decide': {
        staffOnly(me);
        const r = this.db.prepare("SELECT * FROM join_requests WHERE id = ? AND status = 'open'").get(String(d.requestId ?? '')) as RequestRow | undefined;
        if (!r) throw new MsgError('That request was answered already.');
        const c = this.space(r.conv_id, me);
        if (!this.m.moderatesRow(c, me)) throw new MsgError('Only the owner and admins of this group answer requests to join it.');
        const who = this.user(r.user_id);
        const approve = d.approve === true;
        if (approve) {
          if (!who || who.role === 'guest' || who.role === 'bot') throw new MsgError('They are no longer someone from the office. Decline the request instead.');
          if (c.archived) throw new MsgError('This group is archived. Restore it before letting anyone in.');
          if (!this.m.isMember(c.id, who.id)) {
            if (!this.m.ensureMember(c.id, who.id, me)) throw new MsgError('They could not be added.');
            this.m.postNotice(c.id, me.id, 'added', [who.id], 'joinApproved');
          }
        } else {
          this.m.postNotice(c.id, me.id, 'declined', [r.user_id]);
        }
        this.db.prepare('UPDATE join_requests SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?').run(approve ? 'approved' : 'declined', me.id, this.now(), r.id);
        this.d.deliver([r.user_id], 'group.join.answered', () => ({ convId: c.id, name: c.name ?? 'Group', approved: approve }));
        this.deskChanged(this.moderators(c));
        return { ok: true } satisfies Ops['group.join.decide']['res'];
      }

      case 'group.desk': {
        if (me.role === 'guest' || me.role === 'bot') return { requests: [], suggestions: [] } satisfies Ops['group.desk']['res'];
        const open = this.db.prepare(`SELECT r.* FROM join_requests r JOIN conversations c ON c.id = r.conv_id JOIN conv_members m ON m.conv_id = r.conv_id AND m.user_id = ?
          WHERE r.status = 'open' AND c.deleted_at IS NULL ORDER BY r.created_at`).all(me.id) as unknown as RequestRow[];
        const requests = open.filter((r) => { const c = this.m.convRow(r.conv_id)!; return this.m.moderatesRow(c, me) && !this.m.isMember(c.id, r.user_id); }).map((r) => this.requestView(r));
        const rows = this.db.prepare(`SELECT s.* FROM group_suggestions s JOIN conversations c ON c.id = s.conv_id
          WHERE s.user_id = ? AND s.done_at IS NULL AND c.deleted_at IS NULL AND c.archived = 0 ORDER BY s.created_at`).all(me.id) as unknown as SuggestionRow[];
        const suggestions = rows.filter((s) => this.m.isMember(s.conv_id, me.id)).map((s): GroupSuggestion => ({
          id: s.id, convId: s.conv_id, convName: this.m.convRow(s.conv_id)?.name ?? 'Group', kind: s.kind, since: s.since, by: s.by_id, note: s.note, createdAt: s.created_at,
        }));
        return { requests, suggestions } satisfies Ops['group.desk']['res'];
      }

      case 'group.suggestion.answer': {
        const s = this.db.prepare('SELECT * FROM group_suggestions WHERE id = ? AND user_id = ? AND done_at IS NULL').get(String(d.id ?? ''), me.id) as SuggestionRow | undefined;
        if (!s) throw new MsgError('That was answered already.');
        if (d.archive === true) this.m.handle('conv.archive', me, { convId: s.conv_id, archived: true });
        this.db.prepare('UPDATE group_suggestions SET done_at = ?, outcome = ? WHERE id = ?').run(this.now(), d.archive === true ? 'archived' : 'kept', s.id);
        this.deskChanged([me.id]);
        return { ok: true } satisfies Ops['group.suggestion.answer']['res'];
      }

      case 'admin.groups.list':
      case 'admin.groups.archive':
      case 'admin.groups.nudge': {
        if (!isAdmin(me)) throw new MsgError('Only administrators can do that.');
        if (op === 'admin.groups.list') {
          const rows = this.db.prepare("SELECT * FROM conversations WHERE kind = 'space' AND everyone = 0 AND deleted_at IS NULL ORDER BY name COLLATE NOCASE").all() as unknown as ConvRow[];
          return rows.map((c) => this.directoryRow(c, me)) satisfies Ops['admin.groups.list']['res'];
        }
        const c = this.m.convRow(String(d.convId ?? ''));
        if (!c || c.kind !== 'space' || c.everyone || c.deleted_at) throw new MsgError('Group not found.');
        if (op === 'admin.groups.archive') {
          this.m.setArchived(c.id, me.id, d.archived === true);
          return this.directoryRow(this.m.convRow(c.id)!, me) satisfies Ops['admin.groups.archive']['res'];
        }
        const owner = this.ownerOf(c);
        if (!owner) throw new MsgError('This group has no owner at the office. Open it from inside, or ask one of its admins to take it over.');
        if (this.db.prepare("SELECT 1 FROM group_suggestions WHERE conv_id = ? AND user_id = ? AND kind = 'nudge' AND done_at IS NULL").get(c.id, owner)) throw new MsgError('Its owner has been asked already and has not answered yet.');
        this.db.prepare("INSERT INTO group_suggestions (id, conv_id, user_id, kind, note, by_id, since, created_at) VALUES (?, ?, ?, 'nudge', ?, ?, ?, ?)")
          .run(ulid(), c.id, owner, clean(d.note, 200), me.id, this.now(), this.now());
        this.deskChanged([owner]);
        return { ok: true } satisfies Ops['admin.groups.nudge']['res'];
      }
    }
    return undefined;
  }

  /** Control room ▸ Groups: facts about a group, never its messages (an administrator outside it reads nothing). */
  private directoryRow(c: ConvRow, me: PublicUser): GroupDirectoryRow {
    const members = this.m.members(c.id);
    const roles = new Map(this.d.users().map((u) => [u.id, u.role] as const));
    return {
      id: c.id, name: c.name ?? 'Group', project: c.project ?? null, topic: c.topic, private: !!c.private, findable: !!c.findable,
      ownerId: c.created_by ?? null, ownerGone: !this.ownerOf(c), members: members.length, guests: members.filter((id) => roles.get(id) === 'guest').length,
      createdAt: c.created_at, lastActivity: this.lastActivity(c.id), archived: !!c.archived, joined: members.includes(me.id),
    };
  }
}
