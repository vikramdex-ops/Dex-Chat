// Spaces, Direct conversations, messages, side-tracks, reactions, pins, read state and
// typing, stored on the hub (SQLite). Every operation is authorised by membership.
import type { DatabaseSync } from 'node:sqlite';
import { MENTION_RE, cleanProject, hashtags, projectFromText, ulid } from '@dex/core';
import { addWraps, isSealed, sealsFiles } from '@dex/core/e2e';
import { encryptionRequiredMessage } from '@dex/core/e2e-client';
import { applyDlp, dlpBlockedMessage } from '@dex/core/dlp';
import type { DlpRule } from '@dex/core/dlp';
import type { EventName, Conversation, DeletedGroup, NotifyLevel, FileInfo, FlowEvent, FormField, FormView, Message, MessagePreview, Ops, PollView, PublicUser, ReportItem } from '@dex/core';
import type { FileStore } from './files.ts';

export class MsgError extends Error {}

const cleanBody = (v: unknown) => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim() : '');

interface ReportRow { id: string; message_id: string; conv_id: string; conv_name: string | null; conv_kind: string; author_id: string; reporter_id: string; reason: string; text: string; quoted: number; created_at: number; status: string; resolved_by: string | null; resolved_at: number | null }
const toReport = (r: ReportRow): ReportItem => ({
  id: r.id, messageId: r.message_id, convId: r.conv_id, convName: r.conv_kind === 'space' ? r.conv_name ?? 'Space' : 'Direct conversation',
  authorId: r.author_id, reporterId: r.reporter_id, reason: r.reason, text: r.text, quoted: !!r.quoted, createdAt: r.created_at,
  status: r.status === 'removed' || r.status === 'dismissed' ? r.status : 'open', resolvedBy: r.resolved_by, resolvedAt: r.resolved_at,
});

function parseSystem(raw: string): Message['system'] {
  try {
    const s = JSON.parse(raw) as { kind?: string; users?: unknown; name?: unknown };
    if (!['joined', 'left', 'added', 'removed', 'renamed', 'away', 'promoted', 'demoted', 'owner', 'archived', 'restored', 'opened', 'closed', 'described', 'deleted', 'undeleted', 'declined'].includes(String(s.kind))) return null;
    const why = (s as { why?: unknown }).why;
    return { kind: s.kind as NonNullable<Message['system']>['kind'], users: Array.isArray(s.users) ? s.users.map(String).slice(0, 50) : [], ...(typeof s.name === 'string' ? { name: s.name } : {}), ...(typeof (s as { until?: unknown }).until === 'number' ? { until: (s as { until: number }).until } : {}), ...(why === 'guestEnded' || why === 'guestExpired' || why === 'joinApproved' ? { why } : {}) };
  } catch { return null; }
}

function parseForward(raw: string): Message['forwardedFrom'] {
  try {
    const f = JSON.parse(raw) as NonNullable<Message['forwardedFrom']>;
    return typeof f.authorId === 'string' ? f : null;
  } catch { return null; }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT,
  topic TEXT,
  private INTEGER NOT NULL DEFAULT 0,
  everyone INTEGER NOT NULL DEFAULT 0,
  direct_key TEXT UNIQUE,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conv_members (
  conv_id TEXT NOT NULL REFERENCES conversations(id),
  user_id TEXT NOT NULL,
  joined_at INTEGER NOT NULL,
  last_read_id TEXT,
  muted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conv_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_conv_members_user ON conv_members(user_id);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conv_id TEXT NOT NULL REFERENCES conversations(id),
  author_id TEXT NOT NULL,
  body TEXT NOT NULL,
  parent_id TEXT,
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  client_id TEXT,
  UNIQUE (author_id, client_id)
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conv_id, parent_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_parent ON messages(parent_id, id);
CREATE TABLE IF NOT EXISTS reactions (
  message_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id, emoji)
);
CREATE TABLE IF NOT EXISTS mentions (
  message_id TEXT NOT NULL,
  conv_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_mentions_user ON mentions(user_id, conv_id, message_id);
CREATE TABLE IF NOT EXISTS polls (
  message_id TEXT PRIMARY KEY,
  question TEXT NOT NULL,
  options TEXT NOT NULL,
  multi INTEGER NOT NULL DEFAULT 0,
  anonymous INTEGER NOT NULL DEFAULT 0,
  closes_at INTEGER,
  closed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS poll_votes (
  message_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  option INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id, option)
);
CREATE TABLE IF NOT EXISTS forms (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT,
  fields TEXT NOT NULL,
  closed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS form_responses (
  form_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  answers TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (form_id, user_id)
);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(body, message_id UNINDEXED, conv_id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
`;

export interface ConvRow { id: string; kind: 'space' | 'direct'; name: string | null; topic: string | null; private: number; everyone: number; created_by: string; created_at: number; archived: number; post_policy: 'everyone' | 'moderators'; add_policy?: 'everyone' | 'moderators'; project?: string | null; mention_policy?: 'everyone' | 'moderators'; pin_policy?: 'everyone' | 'moderators'; link_policy?: 'everyone' | 'moderators'; findable?: number; deleted_at?: number | null; deleted_by?: string | null; deleted_members?: string | null }
export interface MsgRow { id: string; conv_id: string; author_id: string; body: string; parent_id: string | null; created_at: number; edited_at: number | null; deleted: number; pinned: number; pin_until?: number | null; client_id: string | null; forwarded: string | null; ref?: string | null; system?: string | null; reply_to?: string | null; removed_by?: string | null; removed_reason?: string | null; plain?: string | null }

const SEALED_FILES_ONLY = 'Encrypted files stay in the end-to-end encrypted Direct conversation they were sent in. Save the file and attach it again to share it somewhere else.';

function parsePlain(raw: string): Message['plain'] {
  try {
    const v = JSON.parse(raw) as { reason?: unknown; users?: unknown };
    if ((v.reason === 'no-key' || v.reason === 'sender' || v.reason === 'meeting') && Array.isArray(v.users)) return { reason: v.reason, users: v.users.filter((u): u is string => typeof u === 'string') };
  } catch { /* fall through */ }
  return null;
}

/** The smallest message id from a moment on (ids start with their time, in Crockford base32). */
function idFrom(time: number): string {
  const A = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  let t = Math.max(0, Math.floor(time));
  let out = '';
  for (let i = 0; i < 10; i++) { out = A[t % 32] + out; t = Math.floor(t / 32); }
  return out + '0'.repeat(16);
}

const notifyLevel = (v: unknown): NotifyLevel => (v === 'mentions' || v === 'none' ? v : 'all');
/** Policy words a hub knows: anything else is refused by name, never skipped. */
const POLICY_FIELDS = ['postPolicy', 'addPolicy', 'mentionPolicy', 'pinPolicy', 'linkPolicy'] as const;
const POLICY_COLUMN: Record<(typeof POLICY_FIELDS)[number], string> = { postPolicy: 'post_policy', addPolicy: 'add_policy', mentionPolicy: 'mention_policy', pinPolicy: 'pin_policy', linkPolicy: 'link_policy' };

const MAX_BODY = 8000;
const OTHER_COMPANY = 'Guests cannot message or call guests of another company here. Write in the Space you share, or ask someone from the office to start a group chat.';
/** An end-to-end encrypted message is larger than its text (base64 and a key per device). */
const MAX_SEALED = 96_000;
const EMOJI_RE = /^[\p{Extended_Pictographic}\p{Emoji_Component}‍️]{1,16}$/u;

export class Messaging {
  private readonly db: DatabaseSync;
  /** Delivers an event to a set of users (all their connected devices). */
  private readonly deliver: (userIds: string[], name: EventName, data: (userId: string) => unknown) => void;
  private readonly users: () => PublicUser[];
  private readonly files: FileStore;
  /** Called before a message is edited or deleted (compliance keeps earlier versions). */
  beforeChange: ((msg: MsgRow, change: 'edit' | 'delete', actorId: string) => void) | null = null;
  /** The office policy: how long after sending an author may edit or delete (null: any time). */
  editWindowMs: () => number | null = () => null;
  dlpRules: () => DlpRule[] = () => [];
  /** A reaction was added or removed (the hub keeps the history for reaction insights). */
  onReaction: ((messageId: string, convId: string, userId: string, emoji: string, on: boolean) => void) | null = null;
  /** After a message is posted; nothing waits for it (link previews warm their cache). */
  afterSend: ((msg: Message, author: PublicUser) => void) | null = null;
  /** Automations hear about new messages, reactions and confirmed responses (src/flows.ts). */
  observe: ((e: FlowEvent) => void) | null = null;
  /** Tags Automations added to a message, kept when its text is indexed again. */
  keptTags: (messageId: string) => string[] = () => [];
  /** Other parts of the hub add to a message as each person sees it (Decisions, references, hidden link cards). */
  readonly viewExtras: Array<(r: MsgRow, viewer: string | null) => Partial<Message>> = [];
  /** Other parts of the hub forget their data about a message removed for good (retention). */
  readonly purgeExtras: Array<(messageId: string) => void> = [];

  /** People among these with no end-to-end encryption key on any approved device (set by the hub). */
  keyless: (userIds: string[]) => string[] = () => [];
  /** The office requires Direct messages to be end-to-end encrypted (Control room ▸ Policies). */
  requireE2E: () => boolean = () => false;

  /**
   * Why a Direct message is going out without end-to-end encryption, or null when it is sealed or
   * encryption does not apply (Spaces, integrations, polls, references, notices). Throws when the
   * office requires encryption, so an older app cannot post plain text where the policy forbids it.
   */
  private plainReason(me: PublicUser, c: ConvRow, body: string, hasFiles: boolean): Message['plain'] {
    if (c.kind !== 'direct' || isSealed(body) || (!body && !hasFiles) || me.role === 'bot') return null;
    const members = this.members(c.id);
    const roles = new Map(this.users().map((u) => [u.id, u.role]));
    if (members.some((m) => roles.get(m) === 'bot')) return null;
    const keyless = this.keyless(members);
    const plain: NonNullable<Message['plain']> = keyless.length ? { reason: 'no-key', users: keyless } : { reason: 'sender', users: [me.id] };
    if (this.requireE2E()) {
      const names = new Map(this.users().map((u) => [u.id, u.displayName]));
      throw new MsgError(encryptionRequiredMessage(plain.users.map((u) => (u === me.id && plain.reason === 'sender' ? 'This app' : names.get(u) ?? 'Someone'))));
    }
    return plain;
  }

  /** Office data-loss rules on a message the hub can read: throws when blocked, returns it masked otherwise. */
  guardText(body: string, convId: string): string {
    if (!body || isSealed(body)) return body;
    const rules = this.dlpRules();
    if (!rules.length) return body;
    const withGuests = !!this.db.prepare(`SELECT 1 FROM conv_members m JOIN users u ON u.id = m.user_id WHERE m.conv_id = ? AND u.role = 'guest' LIMIT 1`).get(convId);
    const r = applyDlp(body, rules, { withGuests });
    if (r.blockedBy) throw new MsgError(dlpBlockedMessage(r.blockedBy));
    return r.text;
  }
  /** Does this office emoji exist (for :name: reactions)? */
  customEmoji: (name: string) => boolean = () => false;
  private checkWindow(msg: MsgRow, what: 'edited' | 'deleted'): void {
    const w = this.editWindowMs();
    if (w !== null && Date.now() - msg.created_at > w) {
      const mins = Math.round(w / 60_000);
      throw new MsgError(`Messages can be ${what} for ${mins >= 120 && mins % 60 === 0 ? `${mins / 60} hours` : `${mins} minute${mins === 1 ? '' : 's'}`} after sending.`);
    }
  }

  constructor(db: DatabaseSync, deliver: Messaging['deliver'], users: () => PublicUser[], files: FileStore) {
    this.db = db;
    this.deliver = deliver;
    this.users = users;
    this.files = files;
    db.exec(SCHEMA);
    // hubs from before forwarding existed
    const cols = (db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>).map((c) => c.name);
    if (!cols.includes('forwarded')) db.exec('ALTER TABLE messages ADD COLUMN forwarded TEXT');
    // a reference to a message or file elsewhere (like a forward, but pointing rather than copying)
    if (!cols.includes('ref')) db.exec('ALTER TABLE messages ADD COLUMN ref TEXT');
    // join/leave/rename notices are messages with a system field
    if (!cols.includes('system')) db.exec('ALTER TABLE messages ADD COLUMN system TEXT');
    if (!cols.includes('reply_to')) db.exec('ALTER TABLE messages ADD COLUMN reply_to TEXT');
    if (!cols.includes('removed_by')) { db.exec('ALTER TABLE messages ADD COLUMN removed_by TEXT'); db.exec('ALTER TABLE messages ADD COLUMN removed_reason TEXT'); }
    if (!cols.includes('pin_until')) db.exec('ALTER TABLE messages ADD COLUMN pin_until INTEGER');
    // a Direct message sent without end-to-end encryption, and why (shown with an open lock)
    if (!cols.includes('plain')) db.exec('ALTER TABLE messages ADD COLUMN plain TEXT');
    db.exec('CREATE TABLE IF NOT EXISTS form_files (form_id TEXT NOT NULL, file_id TEXT NOT NULL, PRIMARY KEY (form_id, file_id))');
    // a file given as a form answer opens for the form's author and administrators
    files.extraRead = (userId, fileId) => !!db.prepare(`SELECT 1 FROM form_files ff JOIN forms fo ON fo.id = ff.form_id JOIN messages m ON m.id = fo.message_id
      JOIN users u ON u.id = ? WHERE ff.file_id = ? AND (m.author_id = u.id OR u.role IN ('owner', 'admin')) LIMIT 1`).get(userId, fileId);
    db.exec(`CREATE TABLE IF NOT EXISTS message_tags (message_id TEXT NOT NULL, conv_id TEXT NOT NULL, tag TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (message_id, tag));
      CREATE INDEX IF NOT EXISTS idx_tags_tag ON message_tags(tag, created_at);`);
    db.exec(`CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY, message_id TEXT NOT NULL, conv_id TEXT NOT NULL, author_id TEXT NOT NULL, reporter_id TEXT NOT NULL,
      reason TEXT NOT NULL, text TEXT NOT NULL, quoted INTEGER NOT NULL, created_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'open', resolved_by TEXT, resolved_at INTEGER, UNIQUE (message_id, reporter_id))`);
    // sidebar organisation, timed mute, archive, moderation (hubs from before these existed)
    const add = (table: string, col: string, def: string) => {
      const have = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === col);
      if (!have) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
    };
    add('conv_members', 'pinned_at', 'INTEGER');
    add('conv_members', 'section', 'TEXT');
    add('conv_members', 'muted_until', 'INTEGER');
    add('conv_members', 'moderator', 'INTEGER NOT NULL DEFAULT 0');
    // delivery receipts: the newest message one of the person's devices has received
    add('conv_members', 'last_delivered_id', 'TEXT');
    add('conversations', 'archived', 'INTEGER NOT NULL DEFAULT 0');
    add('conversations', 'post_policy', "TEXT NOT NULL DEFAULT 'everyone'");
    // who adds people to a Space: any member, or its owner and admins only
    add('conversations', 'add_policy', "TEXT NOT NULL DEFAULT 'everyone'");
    // a Space's project number, a field of its own (it used to be read out of the name and description)
    add('conversations', 'project', 'TEXT');
    // a deleted Space is hidden, never erased: when, by whom, and who was in it (their conv_members rows, put back on restore)
    add('conversations', 'deleted_at', 'INTEGER');
    add('conversations', 'deleted_by', 'TEXT');
    add('conversations', 'deleted_members', 'TEXT');
    // who may @everyone, who pins for everyone, who adds links (any member, or the owner and admins); a closed
    // Space found by name, people asking to join (docs/GROUPS.md). Spaces from before keep what they had: anyone.
    add('conversations', 'mention_policy', "TEXT NOT NULL DEFAULT 'everyone'");
    add('conversations', 'pin_policy', "TEXT NOT NULL DEFAULT 'everyone'");
    add('conversations', 'link_policy', "TEXT NOT NULL DEFAULT 'moderators'");
    add('conversations', 'findable', 'INTEGER NOT NULL DEFAULT 0');
    // each person's own alert level for a conversation: all, mentions (and replies, keywords) or none
    add('conv_members', 'notify', "TEXT NOT NULL DEFAULT 'all'");
    this.migrateProjects();
    // people from the office who may open a deleted Space read its files too; guests never
    { const prev = files.extraRead; files.extraRead = (userId, fileId) => prev(userId, fileId) || this.deletedFileReadable(userId, fileId); }
    // hubs upgraded from a version without search: index what is already there
    db.exec('CREATE TABLE IF NOT EXISTS search_rows (n INTEGER PRIMARY KEY, message_id TEXT NOT NULL UNIQUE)');
    const indexed = (db.prepare('SELECT COUNT(*) AS n FROM messages_fts').get() as { n: number }).n;
    if (!indexed) {
      for (const r of db.prepare('SELECT id, conv_id, body FROM messages WHERE deleted = 0 ORDER BY id').all() as Array<{ id: string; conv_id: string; body: string }>) this.index(r.id, r.conv_id, r.body);
    }
    this.alignSearchIndex();
    // search with filters and the Activity feed walk messages newest first
    db.exec('CREATE INDEX IF NOT EXISTS idx_messages_author ON messages(author_id, id)');
    // unread counts read a conversation's messages after the person's read mark, side-track replies included
    db.exec('CREATE INDEX IF NOT EXISTS idx_messages_conv_id ON messages(conv_id, id)');
    // Side-track replies count as unread since this version. Hubs from before never counted them, so
    // the replies already there are taken as read: only those sent from now on are counted.
    db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    // an open Space or the Office Space that someone made a guest was taken out of (wasTakenOut)
    db.exec('CREATE TABLE IF NOT EXISTS conv_left (conv_id TEXT NOT NULL, user_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (conv_id, user_id))');
    // (one transaction: the newest reply and the mark are read and written together, and the first value written stays)
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('replies_unread_after', COALESCE((SELECT MAX(id) FROM messages WHERE parent_id IS NOT NULL), ''))").run();
      this.repliesAfter = (db.prepare("SELECT value FROM meta WHERE key = 'replies_unread_after'").get() as { value: string }).value;
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    // the newest side-track reply of a conversation, looked up rather than scanned (sent with every copy of it)
    db.exec('CREATE INDEX IF NOT EXISTS idx_messages_replies ON messages(conv_id, id) WHERE parent_id IS NOT NULL AND deleted = 0');
  }

  /** The newest side-track reply of a conversation that is not deleted (idx_messages_replies). */
  private lastReplyOf(convId: string): string | null {
    return (this.db.prepare('SELECT MAX(id) AS id FROM messages INDEXED BY idx_messages_replies WHERE conv_id = ? AND parent_id IS NOT NULL AND deleted = 0').get(convId) as { id: string | null }).id;
  }

  /** Side-track replies up to this id (sent before the hub counted them) are never unread; '' on a hub that always counted them. */
  private repliesAfter = '';

  /**
   * Search reads its index newest first and stops after a page. For that each indexed message has
   * a number of its own in `search_rows` (an INTEGER PRIMARY KEY, so it never changes), given in
   * the order messages are sent and kept when a message is indexed again after an edit; the index
   * row uses that number as its rowid. It also finds a message's index row without a scan. Hubs
   * from before this are renumbered once, in message order, keeping the indexed text.
   */
  private alignSearchIndex(): void {
    const db = this.db;
    db.exec('CREATE TABLE IF NOT EXISTS search_layout (v INTEGER NOT NULL)');
    if ((db.prepare('SELECT v FROM search_layout').get() as { v: number } | undefined)?.v === 2) return;
    db.exec('BEGIN');
    try {
      db.exec(`CREATE TEMP TABLE fts_move AS SELECT f.message_id AS message_id, MIN(f.body) AS body, MIN(f.conv_id) AS conv_id
        FROM messages_fts f JOIN messages m ON m.id = f.message_id GROUP BY f.message_id ORDER BY f.message_id`);
      db.exec('DELETE FROM messages_fts');
      db.exec('DELETE FROM search_rows');
      db.exec('INSERT INTO search_rows (message_id) SELECT message_id FROM fts_move ORDER BY message_id');
      db.exec('INSERT INTO messages_fts (rowid, body, message_id, conv_id) SELECT s.n, x.body, x.message_id, x.conv_id FROM fts_move x JOIN search_rows s ON s.message_id = x.message_id');
      db.exec('DROP TABLE temp.fts_move');
      db.exec('DELETE FROM search_layout');
      db.exec('INSERT INTO search_layout (v) VALUES (2)');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  /** Take a message out of the search index (it keeps its place for when it is indexed again). */
  private unindex(messageId: string): void {
    this.db.prepare('DELETE FROM messages_fts WHERE rowid = (SELECT n FROM search_rows WHERE message_id = ?)').run(messageId);
  }

  /** Searchable text: mentions become names so "@priya" and "priya" both find the message. */
  private index(messageId: string, convId: string, body: string): void {
    this.unindex(messageId);
    this.db.prepare('DELETE FROM message_tags WHERE message_id = ?').run(messageId);
    // end-to-end encrypted text cannot be (and must not be) searched on the hub
    if (!body || isSealed(body)) return;
    const tagAt = Date.now();
    for (const t of [...hashtags(body), ...this.keptTags(messageId)]) this.db.prepare('INSERT OR IGNORE INTO message_tags (message_id, conv_id, tag, created_at) VALUES (?, ?, ?, ?)').run(messageId, convId, t, tagAt);
    const names = new Map(this.users().map((u) => [u.id, u.displayName] as const));
    const text = body.replace(/<@all>/g, '@everyone').replace(/<@([0-9A-Z]{26})>/g, (_, id: string) => `@${names.get(id) ?? ''}`);
    this.db.prepare('INSERT OR IGNORE INTO search_rows (message_id) VALUES (?)').run(messageId);
    this.db.prepare('INSERT INTO messages_fts (rowid, body, message_id, conv_id) SELECT n, ?, ?, ? FROM search_rows WHERE message_id = ?').run(text, messageId, convId, messageId);
  }

  // ------------------------------------------------------------ helpers
  private conv(id: string): ConvRow | undefined {
    return this.db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as ConvRow | undefined;
  }

  /**
   * Once per hub: Spaces made before the project number was a field get theirs from their text. A number
   * at the front of the description moves out of it; one in the name is copied. Running it again changes nothing.
   */
  migrateProjects(force = false): number {
    this.db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    if (!force && this.db.prepare("SELECT 1 FROM meta WHERE key = 'conv_project_migrated'").get()) return 0;
    const rows = this.db.prepare("SELECT id, name, topic FROM conversations WHERE kind = 'space' AND everyone = 0 AND project IS NULL").all() as Array<{ id: string; name: string | null; topic: string | null }>;
    let n = 0;
    for (const r of rows) {
      const p = projectFromText(r.name, r.topic);
      if (!p.project) continue;
      this.db.prepare('UPDATE conversations SET project = ?, topic = ? WHERE id = ?').run(p.project, p.topic, r.id);
      n++;
    }
    this.db.prepare("INSERT INTO meta (key, value) VALUES ('conv_project_migrated', '1') ON CONFLICT(key) DO NOTHING").run();
    return n;
  }

  /** Set by the hub: the office's audit log. */
  audit: (actor: string, action: string, target: string, detail?: unknown) => void = () => {};

  /**
   * Set by guests.ts. Someone from the office putting a guest into a Space needs what inviting a guest to it
   * needs (`error` gives the reason when they may not; convId null for a Space being made), and the guest's
   * place in it is recorded as an access of its own (`done`).
   */
  guestEntry: { error: (to: string | null, by: PublicUser, guestIds: string[]) => string | null; done: (convId: string, kind: 'space' | 'direct', guestIds: string[], by: PublicUser) => void } | null = null;
  /** Set by guests.ts: when a deleted Space is restored, is this guest still to be in it? */
  guestAllowed: (convId: string, userId: string) => boolean = () => true;
  /** Told when a Space is deleted, and when one is restored (open invites are withdrawn; its automations stop and start). */
  readonly onDeleted: Array<(convId: string) => void> = [];
  readonly onRestored: Array<(convId: string) => void> = [];

  /** Told when a guest is no longer in a conversation, however that came about: their call, pointers and meetings there end too. */
  /** `deleted`: only because the Space was deleted, so it may come back to them. */
  readonly onGuestOut: Array<(convId: string, guestId: string, actorId: string, deleted: boolean) => void> = [];
  private guestOut(convId: string, ids: string[], actorId: string, deleted = false): void {
    for (const g of this.guestsAmong(ids)) for (const f of this.onGuestOut) f(convId, g, actorId, deleted);
  }

  /**
   * Was this person in the conversation once, and then left it or was taken out? For a guest, who keeps nothing
   * of a conversation after that. (Someone who was only ever let into one meeting was never in it.)
   */
  wasTakenOut(convId: string, userId: string): boolean {
    if (this.isMember(convId, userId)) return false;
    if (this.conv(convId)?.deleted_at) return true;
    if (this.db.prepare('SELECT 1 FROM conv_left WHERE conv_id = ? AND user_id = ?').get(convId, userId)) return true;
    if (this.guestGrants && this.db.prepare('SELECT 1 FROM guest_grants WHERE conv_id = ? AND user_id = ? AND ended_at IS NOT NULL LIMIT 1').get(convId, userId)) return true;
    return (this.db.prepare(`SELECT system FROM messages WHERE conv_id = ? AND system IS NOT NULL AND instr(system, ?) > 0`).all(convId, userId) as Array<{ system: string }>)
      .some((r) => { const s = parseSystem(r.system); return (s?.kind === 'removed' || s?.kind === 'left') && s.users.includes(userId); });
  }

  private guestsAmong(ids: string[]): string[] {
    // asked of the table itself: a guest whose devices are all signed out is still a guest
    const guests = new Set((this.db.prepare("SELECT id FROM users WHERE role = 'guest'").all() as Array<{ id: string }>).map((u) => u.id));
    return ids.filter((u) => guests.has(u));
  }

  /**
   * Guests of different companies meet only where the office brought them together. Is one of these people a guest
   * of another company than `guestId`? Companies are what their invites say; no company is never the same one.
   */
  private otherCompany(guestId: string, ids: string[]): boolean {
    const company = new Map((this.db.prepare("SELECT id, guest_company AS c FROM users WHERE role = 'guest'").all() as Array<{ id: string; c: string | null }>)
      .map((u) => [u.id, (u.c ?? '').trim().replace(/\s+/g, ' ').toLowerCase()]));
    const own = company.get(guestId);
    return ids.some((u) => u !== guestId && company.has(u) && (!own || company.get(u) !== own));
  }

  /** Why a guest may not write or call in this Direct: guests of another company are in it, and nobody from the office. Null when they may. */
  guestsApart(convId: string, userId: string): string | null {
    if (this.conv(convId)?.kind !== 'direct' || !this.guestsAmong([userId]).length) return null;
    const members = this.members(convId);
    if (!this.otherCompany(userId, members)) return null;
    const staff = this.db.prepare("SELECT 1 FROM users WHERE id = ? AND role NOT IN ('guest', 'bot')");
    return members.some((u) => staff.get(u)) ? null : OTHER_COMPANY;
  }

  /**
   * A guest's access to a conversation is over: they are out of it, everything they wrote stays, and the
   * conversation is told. `why`: someone ended it, or its time was up.
   */
  dropGuest(convId: string, guestId: string, actorId: string, why: 'ended' | 'expired'): void {
    const c = this.conv(convId);
    if (!c || !this.isMember(convId, guestId)) return;
    this.db.prepare('DELETE FROM conv_members WHERE conv_id = ? AND user_id = ?').run(convId, guestId);
    this.guestGone(convId, guestId, actorId, why);
  }

  /** Only the taking out, with no telling: for guests.ts, which tells (guestGone) once all of an ending is safely written. */
  takeOut(convId: string, guestId: string): boolean {
    if (!this.conv(convId) || !this.isMember(convId, guestId)) return false;
    this.db.prepare('DELETE FROM conv_members WHERE conv_id = ? AND user_id = ?').run(convId, guestId);
    return true;
  }

  /** The telling, for a guest already taken out of a conversation. */
  guestGone(convId: string, guestId: string, actorId: string, why: 'ended' | 'expired'): void {
    if (!this.conv(convId)) return;
    const name = (this.db.prepare('SELECT display_name FROM users WHERE id = ?').get(guestId) as { display_name: string } | undefined)?.display_name;
    this.deliver([guestId], 'conv.removed', () => ({ convId }));
    this.pushConv(convId);
    // apps from before this read it as "removed"; newer ones say whose access ended and why
    this.notice(convId, actorId, 'removed', [guestId], name, undefined, why === 'expired' ? 'guestExpired' : 'guestEnded');
    this.guestOut(convId, [guestId], actorId);
  }

  private wasIn(c: ConvRow): string[] {
    try { return (JSON.parse(c.deleted_members ?? '[]') as Array<{ user_id: string }>).map((r) => r.user_id); } catch { return []; }
  }

  /**
   * A deleted Space's messages and files open, read-only, for the people from the office who were in it when it
   * was deleted (its owner among them). Never for a guest or client, and not for an administrator who was not
   * in it: deleting a Space is not a way to read it.
   */
  private mayViewDeleted(c: ConvRow, user: PublicUser): boolean {
    if (!c.deleted_at || user.role === 'guest' || user.role === 'bot') return false;
    return this.wasIn(c).includes(user.id);
  }

  /** Who brings a deleted Space back: its owner or an administrator only (owner's ruling, 10 December 2026). */
  private mayRestoreDeleted(c: ConvRow, user: PublicUser): boolean {
    return !!c.deleted_at && this.owns(c, user);
  }

  /** Who sees a deleted Space in the list (its name, who was in it, when it went): those who may open it or restore it. */
  private mayListDeleted(c: ConvRow, user: PublicUser): boolean {
    return this.mayViewDeleted(c, user) || this.mayRestoreDeleted(c, user);
  }

  /** A deleted Space this person may open and read. */
  private deletedConv(convId: unknown, me: PublicUser): ConvRow {
    const c = typeof convId === 'string' ? this.conv(convId) : undefined;
    if (!c || !this.mayListDeleted(c, me)) throw new MsgError('Conversation not found.');
    if (!this.mayViewDeleted(c, me)) throw new MsgError('You were not in this group when it was deleted, so its messages and files stay closed to you. You can restore it for the people who were in it.');
    return c;
  }

  private deletedFileReadable(userId: string, fileId: string): boolean {
    const convs = this.db.prepare(`SELECT DISTINCT c.* FROM message_files mf JOIN messages m ON m.id = mf.message_id JOIN conversations c ON c.id = mf.conv_id
      WHERE mf.file_id = ? AND m.deleted = 0 AND c.deleted_at IS NOT NULL`).all(fileId) as unknown as ConvRow[];
    if (!convs.length) return false;
    const user = this.users().find((u) => u.id === userId);
    return !!user && convs.some((c) => this.mayViewDeleted(c, user));
  }

  private deletedView(c: ConvRow, me: PublicUser): DeletedGroup {
    return {
      id: c.id, name: c.name, topic: c.topic, project: c.project ?? null, private: !!c.private, createdBy: c.created_by, createdAt: c.created_at,
      deletedBy: c.deleted_by ?? null, deletedAt: c.deleted_at ?? 0, members: this.wasIn(c),
      messages: (this.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conv_id = ? AND deleted = 0 AND system IS NULL').get(c.id) as { n: number }).n,
      canRestore: this.mayRestoreDeleted(c, me), canOpen: this.mayViewDeleted(c, me),
    };
  }

  members(convId: string): string[] {
    return (this.db.prepare('SELECT user_id FROM conv_members WHERE conv_id = ? ORDER BY joined_at').all(convId) as Array<{ user_id: string }>).map((r) => r.user_id);
  }

  isMember(convId: string, userId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM conv_members WHERE conv_id = ? AND user_id = ?').get(convId, userId);
  }

  /**
   * The Space's owner, one of its admins, or an administrator of the office. The owner and the admins hold
   * their powers only while they are from the office (a member made a guest has none) and in the Space.
   */
  private isModerator(c: ConvRow, user: PublicUser): boolean {
    if (user.role === 'guest' || user.role === 'bot') return false;
    if (user.role === 'owner' || user.role === 'admin') return true;
    const m = this.db.prepare('SELECT moderator FROM conv_members WHERE conv_id = ? AND user_id = ?').get(c.id, user.id) as { moderator: number } | undefined;
    return !!m && (c.created_by === user.id || m.moderator === 1);
  }

  /**
   * The Space's owner (whoever made it, or was handed it), or an administrator of the office. Having made a
   * Space is not enough: its owner is someone from the office who is in it now (for a deleted Space: who was
   * in it when it was deleted).
   */
  private owns(c: ConvRow, user: PublicUser): boolean {
    if (user.role === 'guest' || user.role === 'bot') return false;
    if (user.role === 'owner' || user.role === 'admin') return true;
    return c.created_by === user.id && (c.deleted_at ? this.wasIn(c).includes(user.id) : this.isMember(c.id, user.id));
  }

  /**
   * Who a Space passes to when its owner goes (leaves, is removed, or becomes a guest): its longest-standing
   * admin, else its longest-standing member from the office. Null when only guests and integrations would be left.
   */
  private heirOf(convId: string, goingId: string): string | null {
    const people = new Map(this.users().map((u) => [u.id, u] as const));
    const staff = (this.db.prepare('SELECT user_id, moderator FROM conv_members WHERE conv_id = ? AND user_id != ? ORDER BY joined_at').all(convId, goingId) as Array<{ user_id: string; moderator: number }>)
      .filter((r) => { const u = people.get(r.user_id); return !!u && u.role !== 'guest' && u.role !== 'bot'; });
    return (staff.find((r) => r.moderator === 1) ?? staff[0])?.user_id ?? null;
  }

  private handOn(convId: string, heir: string): void {
    this.db.prepare('UPDATE conversations SET created_by = ? WHERE id = ?').run(heir, convId);
    this.db.prepare('UPDATE conv_members SET moderator = 0 WHERE conv_id = ? AND user_id = ?').run(convId, heir);
  }

  /**
   * Someone from the office was made a guest: they stop being an admin of any Space, and the Spaces they own
   * pass on (as when an owner leaves). A Space with nobody from the office left in it keeps no working owner:
   * an administrator of the office looks after it.
   *
   * They leave the Office Space, and each open Space they were in only because anyone from the office may be:
   * joined by themselves, put there as a default, or made by them. An open Space someone else put them in by
   * name (Add people, or among the people it was made with) stays, as do private Spaces and Direct conversations.
   */
  demotedToGuest(userId: string, actorId: string): void {
    const owned = this.db.prepare("SELECT id FROM conversations WHERE kind = 'space' AND everyone = 0 AND deleted_at IS NULL AND created_by = ?").all(userId) as Array<{ id: string }>;
    const touched = new Set((this.db.prepare('SELECT conv_id FROM conv_members WHERE user_id = ? AND moderator = 1').all(userId) as Array<{ conv_id: string }>).map((r) => r.conv_id));
    this.db.prepare('UPDATE conv_members SET moderator = 0 WHERE user_id = ?').run(userId);
    for (const { id } of owned) {
      const heir = this.isMember(id, userId) ? this.heirOf(id, userId) : null;
      if (heir) { this.handOn(id, heir); this.notice(id, actorId, 'owner', [heir]); }
      touched.add(id);
    }
    for (const c of this.leaveOpen(userId, actorId)) {
      this.deliver([userId], 'conv.removed', () => ({ convId: c.id }));
      touched.add(c.id);
      if (!c.everyone) this.notice(c.id, actorId, 'removed', [userId]);
    }
    for (const id of touched) this.pushConv(id);
  }

  /** The Spaces a person is in only by being from the office, where a guest is not to be: they are taken out, and nobody is told yet. */
  private leaveOpen(userId: string, actorId: string): ConvRow[] {
    const open = this.db.prepare(`SELECT c.* FROM conv_members m JOIN conversations c ON c.id = m.conv_id WHERE m.user_id = ? AND c.kind = 'space' AND c.deleted_at IS NULL AND (c.everyone = 1 OR c.private = 0)`).all(userId) as unknown as ConvRow[];
    const gone = open.filter((c) => c.everyone || !this.addedByName(c, userId));
    for (const c of gone) {
      this.db.prepare('DELETE FROM conv_members WHERE conv_id = ? AND user_id = ?').run(c.id, userId);
      this.db.prepare('INSERT INTO conv_left (conv_id, user_id, at) VALUES (?, ?, ?) ON CONFLICT(conv_id, user_id) DO UPDATE SET at = excluded.at').run(c.id, userId, Date.now());
      this.guestOut(c.id, [userId], actorId);
    }
    return gone;
  }

  /**
   * Once per hub (the hub calls it at start, in one transaction): people made a guest by a version that left them in
   * the Office Space and in open Spaces are taken out of them, by the same rule as `demotedToGuest`. Says who left what.
   */
  settleGuests(): Array<{ userId: string; spaces: Array<{ id: string; name: string | null }> }> {
    return (this.db.prepare("SELECT id FROM users WHERE role = 'guest' ORDER BY id").all() as Array<{ id: string }>)
      .map(({ id }) => ({ userId: id, spaces: this.leaveOpen(id, id).map((c) => ({ id: c.id, name: c.name })) }))
      .filter((r) => r.spaces.length > 0);
  }

  /**
   * Did someone else put this person into the Space? The conversation's notices tell ("added", against "joined"
   * by themselves), and so do a guest invite to it, and being in it from the moment someone else made it. Anything
   * else counts as no. `joinedAt`: for someone not in it now (a deleted Space keeps who was in it).
   */
  private addedByName(c: ConvRow, userId: string, joinedAt?: number): boolean {
    if (this.guestGrants && this.db.prepare(`SELECT 1 FROM guest_grants g LEFT JOIN guest_invites i ON i.id = g.invite_id WHERE g.conv_id = ? AND g.user_id = ? AND g.ended_at IS NULL
      AND (g.invite_id IS NULL OR instr(i.space_ids, g.conv_id) > 0) LIMIT 1`).get(c.id, userId)) return true;
    const last = (this.db.prepare('SELECT author_id, system FROM messages WHERE conv_id = ? AND system IS NOT NULL AND instr(system, ?) > 0 ORDER BY id DESC').all(c.id, userId) as Array<{ author_id: string; system: string }>)
      .map((r) => ({ by: r.author_id, s: parseSystem(r.system) })).find((r) => (r.s?.kind === 'added' || r.s?.kind === 'joined') && r.s.users.includes(userId));
    if (last) return last.s!.kind === 'added' && last.by !== userId;
    if (c.created_by === userId) return false;
    const at = joinedAt ?? (this.db.prepare('SELECT joined_at FROM conv_members WHERE conv_id = ? AND user_id = ?').get(c.id, userId) as { joined_at: number } | undefined)?.joined_at;
    return at !== undefined && at - c.created_at < 2000;
  }

  /** Called on the hub timer: timed mutes end. */
  tick(now = Date.now()): void {
    // pins that end by themselves
    const ended = this.db.prepare('SELECT id FROM messages WHERE pinned = 1 AND pin_until IS NOT NULL AND pin_until <= ?').all(now) as Array<{ id: string }>;
    for (const e of ended) {
      this.db.prepare('UPDATE messages SET pinned = 0, pin_until = NULL WHERE id = ?').run(e.id);
      const row = this.message(e.id);
      if (row) this.pushMessage('msg.updated', row);
    }
    const due = this.db.prepare('SELECT conv_id, user_id FROM conv_members WHERE muted_until IS NOT NULL AND muted_until <= ?').all(now) as Array<{ conv_id: string; user_id: string }>;
    for (const r of due) {
      this.db.prepare('UPDATE conv_members SET muted = 0, muted_until = NULL WHERE conv_id = ? AND user_id = ?').run(r.conv_id, r.user_id);
      this.pushConv(r.conv_id, [r.user_id]);
    }
  }

  private requireMember(convId: string, userId: string): ConvRow {
    const c = this.conv(convId);
    if (!c || !this.inNow(convId, userId)) throw new MsgError('Conversation not found.');
    return c;
  }

  /** Set by guests.ts once its tables are there: guest access is dated per conversation (guest_grants). */
  guestGrants = false;
  /** Set by guests.ts: a guest was refused because their time in a conversation is up; the ending itself is done now, not at the next timer turn. */
  guestOverdue: () => void = () => {};
  /**
   * In the conversation, for sending and reading: a member, and not a guest whose time in it is up. Access ends on its date,
   * not when the hub's timer next comes round to take the guest out. One statement, as the membership check alone was: for
   * someone from the office the grants index simply has nothing.
   */
  private inNow(convId: string, userId: string): boolean {
    if (!this.guestGrants) return this.isMember(convId, userId);
    const now = Date.now();
    const ok = !!this.db.prepare(`SELECT 1 FROM conv_members m WHERE m.conv_id = ? AND m.user_id = ? AND (
        NOT EXISTS (SELECT 1 FROM guest_grants g WHERE g.user_id = m.user_id AND g.conv_id = m.conv_id AND g.ended_at IS NULL AND g.until IS NOT NULL AND g.until < ?)
        OR EXISTS (SELECT 1 FROM guest_grants g WHERE g.user_id = m.user_id AND g.conv_id = m.conv_id AND g.ended_at IS NULL AND (g.until IS NULL OR g.until >= ?)))`).get(convId, userId, now, now);
    // refused though a member: only an overdue guest. Only this path asks twice
    if (!ok && this.isMember(convId, userId)) this.guestOverdue();
    return ok;
  }

  private addMember(convId: string, userId: string): void {
    this.db.prepare('INSERT OR IGNORE INTO conv_members (conv_id, user_id, joined_at) VALUES (?, ?, ?)').run(convId, userId, Date.now());
  }

  private preview(convId: string): MessagePreview | null {
    const r = this.db.prepare('SELECT id, author_id, body, created_at, deleted FROM messages WHERE conv_id = ? AND parent_id IS NULL AND system IS NULL ORDER BY id DESC LIMIT 1')
      .get(convId) as { id: string; author_id: string; body: string; created_at: number; deleted: number } | undefined;
    if (!r) return null;
    let body = r.deleted ? '' : isSealed(r.body) ? '🔒 Encrypted message' : r.body.slice(0, 280);
    if (!r.deleted && this.db.prepare('SELECT 1 FROM polls WHERE message_id = ?').get(r.id)) body = `📊 ${body}`;
    if (!r.deleted && !body) {
      const names = this.files.forMessage(r.id).map((f) => f.name);
      body = names.length ? `📎 ${names.length === 1 ? names[0] : `${names.length} files`}` : '';
    }
    const authorName = this.goneName(convId, r.author_id);
    return { id: r.id, authorId: r.author_id, ...(authorName ? { authorName } : {}), body, createdAt: r.created_at };
  }

  /** The name of someone who wrote in a conversation and is no longer in it; undefined while they are (the people list has them). */
  private goneName(convId: string, authorId: string): string | undefined {
    return (this.db.prepare('SELECT display_name AS n FROM users WHERE id = ? AND NOT EXISTS (SELECT 1 FROM conv_members WHERE conv_id = ? AND user_id = ?)').get(authorId, convId, authorId) as { n: string } | undefined)?.n;
  }

  /** `lastReply`: the conversation's newest reply when already looked up (the same for every viewer). */
  view(c: ConvRow, viewer: string, lastReply: string | null | undefined = undefined): Conversation {
    const m = this.db.prepare('SELECT last_read_id, muted, pinned_at, section, muted_until, notify FROM conv_members WHERE conv_id = ? AND user_id = ?').get(c.id, viewer) as { last_read_id: string | null; muted: number; pinned_at: number | null; section: string | null; muted_until: number | null; notify: string | null } | undefined;
    const lastRead = m?.last_read_id ?? '';
    // a side-track reply counts like a message in the conversation itself
    const unread = m ? (this.db.prepare(`SELECT COUNT(*) AS n FROM messages INDEXED BY idx_messages_conv_id WHERE conv_id = ? AND id > ? AND (parent_id IS NULL OR id > ?) AND deleted = 0 AND system IS NULL AND author_id != ?`)
      .get(c.id, lastRead, this.repliesAfter, viewer) as { n: number }).n : 0;
    const mentions = m ? (this.db.prepare(`SELECT COUNT(*) AS n FROM mentions mn JOIN messages ms ON ms.id = mn.message_id
      WHERE mn.conv_id = ? AND mn.user_id = ? AND ms.deleted = 0 AND ms.author_id != ? AND mn.message_id > ?`).get(c.id, viewer, viewer, lastRead) as { n: number }).n : 0;
    return {
      id: c.id, kind: c.kind, name: c.name, topic: c.topic, private: !!c.private, everyone: !!c.everyone,
      createdBy: c.created_by, createdAt: c.created_at, members: this.members(c.id), lastMessage: this.preview(c.id),
      lastReplyId: lastReply === undefined ? this.lastReplyOf(c.id) : lastReply,
      joined: !!m, unread, mentions, lastReadId: m?.last_read_id ?? null, muted: !!m?.muted,
      reads: this.readsFor(c.id, viewer),
      delivered: this.deliveredFor(c.id),
      pinnedAt: m?.pinned_at ?? null, section: m?.section ?? null, mutedUntil: m?.muted_until ?? null,
      archived: !!c.archived, postPolicy: c.post_policy ?? 'everyone', addPolicy: c.add_policy ?? 'everyone', project: c.project ?? null,
      moderators: (this.db.prepare('SELECT user_id FROM conv_members WHERE conv_id = ? AND moderator = 1').all(c.id) as Array<{ user_id: string }>).map((r) => r.user_id),
      ...this.groupFields(c, viewer, m?.notify),
    };
  }

  /** Other parts of the hub add to a conversation as each person sees it (the group's links bar). */
  readonly convExtras: Array<(convId: string, kind: 'space' | 'direct', viewer: string) => Partial<Conversation>> = [];

  /** A group's rules and the viewer's own alert level (docs/GROUPS.md), and what other parts of the hub add. */
  private groupFields(c: ConvRow, viewer: string, notify: string | null | undefined): Partial<Conversation> {
    const out: Partial<Conversation> = { notify: notifyLevel(notify) };
    if (c.kind === 'space') {
      out.mentionPolicy = c.mention_policy === 'moderators' ? 'moderators' : 'everyone';
      out.pinPolicy = c.pin_policy === 'moderators' ? 'moderators' : 'everyone';
      out.linkPolicy = c.link_policy === 'everyone' ? 'everyone' : 'moderators';
      out.findable = !!c.findable;
    }
    for (const extra of this.convExtras) Object.assign(out, extra(c.id, c.kind, viewer));
    return out;
  }

  /**
   * Many conversations as one person sees them (the Switchboard's list), the same as view() for
   * each: members, read receipts, moderators and unread counts come from one query each rather
   * than several per conversation.
   */
  private viewMany(rows: ConvRow[], viewer: string): Conversation[] {
    if (!rows.length) return [];
    const ids = new Set(rows.map((c) => c.id));
    const byConv = new Map<string, Array<{ user_id: string; last_read_id: string | null; last_delivered_id: string | null; moderator: number; receipts: number }>>();
    // everyone in the conversations the viewer is in (a conversation browsed, not joined, is looked up by itself below)
    for (const r of this.db.prepare(`SELECT cm.conv_id, cm.user_id, cm.last_read_id, cm.last_delivered_id, cm.moderator, COALESCE(u.receipts, 1) AS receipts
      FROM conv_members mine JOIN conv_members cm ON cm.conv_id = mine.conv_id LEFT JOIN users u ON u.id = cm.user_id
      WHERE mine.user_id = ? ORDER BY cm.conv_id, cm.joined_at`).all(viewer) as Array<{ conv_id: string; user_id: string; last_read_id: string | null; last_delivered_id: string | null; moderator: number; receipts: number }>) {
      if (!ids.has(r.conv_id)) continue;
      let list = byConv.get(r.conv_id);
      if (!list) byConv.set(r.conv_id, list = []);
      list.push(r);
    }
    const own = new Map((this.db.prepare('SELECT conv_id, muted, pinned_at, section, muted_until, notify FROM conv_members WHERE user_id = ?').all(viewer) as Array<{ conv_id: string; muted: number; pinned_at: number | null; section: string | null; muted_until: number | null; notify: string | null }>).map((r) => [r.conv_id, r] as const));
    const unread = new Map((this.db.prepare(`SELECT m.conv_id, COUNT(*) AS n FROM conv_members cm CROSS JOIN messages m INDEXED BY idx_messages_conv_id ON m.conv_id = cm.conv_id AND m.id > COALESCE(cm.last_read_id, '')
      WHERE cm.user_id = ? AND (m.parent_id IS NULL OR m.id > ?) AND m.deleted = 0 AND m.system IS NULL AND m.author_id != ? GROUP BY m.conv_id`).all(viewer, this.repliesAfter, viewer) as Array<{ conv_id: string; n: number }>).map((r) => [r.conv_id, r.n] as const));
    // the newest side-track reply: reading the conversation reads up to it
    const lastReply = new Map((this.db.prepare(`SELECT cm.conv_id, (SELECT MAX(m.id) FROM messages m INDEXED BY idx_messages_replies WHERE m.conv_id = cm.conv_id AND m.parent_id IS NOT NULL AND m.deleted = 0) AS id
      FROM conv_members cm WHERE cm.user_id = ?`).all(viewer) as Array<{ conv_id: string; id: string | null }>).map((r) => [r.conv_id, r.id] as const));
    const mentions = new Map((this.db.prepare(`SELECT mn.conv_id, COUNT(*) AS n FROM mentions mn JOIN conv_members cm ON cm.conv_id = mn.conv_id AND cm.user_id = mn.user_id
      JOIN messages ms ON ms.id = mn.message_id WHERE mn.user_id = ? AND ms.deleted = 0 AND ms.author_id != ? AND mn.message_id > COALESCE(cm.last_read_id, '') GROUP BY mn.conv_id`).all(viewer, viewer) as Array<{ conv_id: string; n: number }>).map((r) => [r.conv_id, r.n] as const));
    return rows.map((c) => {
      const list = byConv.get(c.id);
      if (!list) return this.view(c, viewer);
      const mine = list.find((r) => r.user_id === viewer);
      const o = own.get(c.id);
      const share = mine?.receipts !== 0;
      return {
        id: c.id, kind: c.kind, name: c.name, topic: c.topic, private: !!c.private, everyone: !!c.everyone,
        createdBy: c.created_by, createdAt: c.created_at, members: list.map((r) => r.user_id), lastMessage: this.preview(c.id), lastReplyId: lastReply.get(c.id) ?? null,
        joined: !!mine, unread: mine ? unread.get(c.id) ?? 0 : 0, mentions: mine ? mentions.get(c.id) ?? 0 : 0, lastReadId: mine?.last_read_id ?? null, muted: !!o?.muted,
        reads: Object.fromEntries(list.filter((r) => r.user_id === viewer || (share && r.receipts !== 0)).map((r) => [r.user_id, r.last_read_id])),
        delivered: Object.fromEntries(list.flatMap((r) => (r.last_delivered_id ? [[r.user_id, r.last_delivered_id] as const] : []))),
        pinnedAt: o?.pinned_at ?? null, section: o?.section ?? null, mutedUntil: o?.muted_until ?? null,
        archived: !!c.archived, postPolicy: c.post_policy ?? 'everyone', addPolicy: c.add_policy ?? 'everyone', project: c.project ?? null,
        moderators: list.filter((r) => r.moderator === 1).map((r) => r.user_id),
        ...this.groupFields(c, viewer, o?.notify),
      };
    });
  }

  private pollView(messageId: string, viewer: string | null): PollView | null {
    const p = this.db.prepare('SELECT * FROM polls WHERE message_id = ?').get(messageId) as { question: string; options: string; multi: number; anonymous: number; closes_at: number | null; closed: number } | undefined;
    if (!p) return null;
    let texts: string[] = [];
    try { texts = JSON.parse(p.options) as string[]; } catch { /* corrupt row: show no options */ }
    const votes = this.db.prepare('SELECT user_id, option FROM poll_votes WHERE message_id = ? ORDER BY rowid').all(messageId) as Array<{ user_id: string; option: number }>;
    const options = texts.map((text) => ({ text, votes: 0, voters: [] as string[] }));
    const people = new Set<string>();
    const mine: number[] = [];
    for (const v of votes) {
      const o = options[v.option];
      if (!o) continue;
      o.votes++;
      people.add(v.user_id);
      if (!p.anonymous) o.voters.push(v.user_id);
      if (v.user_id === viewer) mine.push(v.option);
    }
    const closed = !!p.closed || (p.closes_at !== null && p.closes_at <= Date.now());
    return { question: p.question, options, multi: !!p.multi, anonymous: !!p.anonymous, closed, closesAt: p.closes_at, voterCount: people.size, mine };
  }

  private formView(messageId: string, viewer: string | null): FormView | null {
    const f = this.db.prepare('SELECT * FROM forms WHERE message_id = ?').get(messageId) as { id: string; title: string; description: string | null; fields: string; closed: number } | undefined;
    if (!f) return null;
    let fields: FormField[] = [];
    try { fields = JSON.parse(f.fields) as FormField[]; } catch { /* corrupt row */ }
    const n = (this.db.prepare('SELECT COUNT(*) AS n FROM form_responses WHERE form_id = ?').get(f.id) as { n: number }).n;
    const mine = viewer ? this.db.prepare('SELECT answers FROM form_responses WHERE form_id = ? AND user_id = ?').get(f.id, viewer) as { answers: string } | undefined : undefined;
    let answers: Record<string, string | string[]> | null = null;
    if (mine) { try { answers = JSON.parse(mine.answers) as Record<string, string | string[]>; } catch { answers = {}; } }
    return { id: f.id, title: f.title, description: f.description, fields, closed: !!f.closed, responses: n, mine: answers };
  }

  /** A message as a given person sees it (null when they cannot). */
  messageFor(id: string, viewer: string): Message | null {
    const r = this.message(id);
    if (!r || !this.isMember(r.conv_id, viewer)) return null;
    return this.messageView(r, viewer);
  }

  private messageView(r: MsgRow, viewer: string | null = null): Message {
    const reactions: Record<string, string[]> = {};
    for (const x of this.db.prepare('SELECT emoji, user_id FROM reactions WHERE message_id = ? ORDER BY created_at').all(r.id) as Array<{ emoji: string; user_id: string }>) {
      (reactions[x.emoji] ??= []).push(x.user_id);
    }
    const replies = r.parent_id ? null : this.db.prepare('SELECT COUNT(*) AS n, MAX(created_at) AS last FROM messages WHERE parent_id = ? AND deleted = 0').get(r.id) as { n: number; last: number | null };
    const mentions = (this.db.prepare('SELECT user_id FROM mentions WHERE message_id = ?').all(r.id) as Array<{ user_id: string }>).map((x) => x.user_id);
    const authorName = this.goneName(r.conv_id, r.author_id);
    return {
      id: r.id, convId: r.conv_id, authorId: r.author_id, ...(authorName ? { authorName } : {}), body: r.deleted ? '' : r.body, parentId: r.parent_id,
      createdAt: r.created_at, editedAt: r.edited_at, deleted: !!r.deleted, pinned: !!r.pinned, pinnedUntil: r.pinned ? r.pin_until ?? null : null, reactions,
      mentions: r.body.includes('<@all>') && !r.deleted ? ['all', ...mentions] : mentions,
      replyCount: replies?.n ?? 0, lastReplyAt: replies?.last ?? null, clientId: r.client_id,
      files: r.deleted ? [] : this.files.forMessage(r.id),
      forwardedFrom: r.forwarded && !r.deleted ? parseForward(r.forwarded) : null,
      system: r.system ? this.systemFor(parseSystem(r.system), viewer) : null,
      removed: r.deleted && r.removed_by && r.removed_by !== r.author_id ? { by: r.removed_by, reason: r.removed_reason ?? null } : null,
      inReplyTo: r.reply_to ? (() => { const p = this.message(r.reply_to!); return p ? { messageId: p.id, authorId: p.author_id } : null; })() : null,
      poll: r.deleted ? null : this.pollView(r.id, viewer),
      ...(r.plain && !r.deleted ? { plain: parsePlain(r.plain) } : {}),
      form: r.deleted ? null : this.formView(r.id, viewer),
      ...(r.deleted || !this.extraView ? {} : this.extraView(r)),
      ...Object.assign({}, ...this.viewExtras.map((f) => f(r, viewer))),
    };
  }

  /** A guest reads that someone is away and until when; not why, nor who stands in for them. */
  private systemFor(s: Message['system'], viewer: string | null): Message['system'] {
    if (s?.kind !== 'away' || !viewer || !this.guestsAmong([viewer]).length) return s;
    return { kind: 'away', users: s.users.slice(0, 1), ...(s.until ? { until: s.until } : {}) };
  }

  /** Cards other parts of the hub attach to messages (flows, tools), looked up by the message. */
  extraView: ((r: MsgRow) => Pick<Message, 'botflow' | 'miniapp'>) | null = null;
  /** Told about every new message (after it is delivered): integrations answer people this way. */
  onPosted: ((author: PublicUser, convId: string, msg: Message) => void) | null = null;

  /** A message as stored (for the parts of the hub that add to messages). */
  row(id: string): MsgRow | undefined {
    return this.message(id);
  }

  /** Send everyone in the conversation the message again, after something about it changed (its card, a Decision). */
  refresh(messageId: string): void { this.pushUpdate(messageId); }
  pushUpdate(id: string): void {
    const row = this.message(id);
    if (row) this.pushMessage('msg.updated', row);
  }

  /** Find the conversation for a message the viewer can see. */
  private visibleMessage(id: unknown, viewer: string): MsgRow {
    const msg = typeof id === 'string' ? this.message(id) : undefined;
    if (!msg || msg.deleted || !this.isMember(msg.conv_id, viewer)) throw new MsgError('Message not found.');
    return msg;
  }

  private message(id: string): MsgRow | undefined {
    return this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as MsgRow | undefined;
  }

  /** Who has read up to where, as this viewer may see it: people who switched read receipts off
   *  are left out, and someone who switched theirs off sees only their own. */
  private readsFor(convId: string, viewer: string): Record<string, string | null> {
    const rows = this.db.prepare(`SELECT cm.user_id, cm.last_read_id, COALESCE(u.receipts, 1) AS receipts FROM conv_members cm
      LEFT JOIN users u ON u.id = cm.user_id WHERE cm.conv_id = ?`).all(convId) as Array<{ user_id: string; last_read_id: string | null; receipts: number }>;
    const mine = rows.find((r) => r.user_id === viewer);
    const share = mine?.receipts !== 0;
    return Object.fromEntries(rows.filter((r) => r.user_id === viewer || (share && r.receipts !== 0)).map((r) => [r.user_id, r.last_read_id]));
  }

  /**
   * Who has the conversation's messages on a device, up to where (delivery receipts). Delivered says
   * nothing about reading, so it is shown whatever the person's read receipts are, like a postman's
   * signature rather than a reply.
   */
  private deliveredFor(convId: string): Record<string, string> {
    const rows = this.db.prepare('SELECT user_id, last_delivered_id FROM conv_members WHERE conv_id = ? AND last_delivered_id IS NOT NULL').all(convId) as Array<{ user_id: string; last_delivered_id: string }>;
    return Object.fromEntries(rows.map((r) => [r.user_id, r.last_delivered_id]));
  }

  private receiptsOn(userId: string): boolean {
    return (this.db.prepare('SELECT COALESCE(receipts, 1) AS r FROM users WHERE id = ?').get(userId) as { r: number } | undefined)?.r !== 0;
  }

  /** Conversations someone is in (to refresh read receipts when they change the setting). */
  convIdsOf(userId: string): string[] {
    return (this.db.prepare('SELECT conv_id FROM conv_members WHERE user_id = ?').all(userId) as Array<{ conv_id: string }>).map((r) => r.conv_id);
  }
  pushConvTo(convId: string): void { this.pushConv(convId); }

  /** A notice in the conversation: someone joined, left, was added or removed, or it was renamed. */
  private notice(convId: string, actorId: string, kind: NonNullable<Message['system']>['kind'], users: string[], name?: string, until?: number, why?: NonNullable<Message['system']>['why']): void {
    const id = ulid();
    this.db.prepare('INSERT INTO messages (id, conv_id, author_id, body, parent_id, created_at, system) VALUES (?, ?, ?, ?, NULL, ?, ?)')
      .run(id, convId, actorId, '', Date.now(), JSON.stringify({ kind, users, ...(name ? { name } : {}), ...(until ? { until } : {}), ...(why ? { why } : {}) }));
    const row = this.message(id);
    if (row) this.pushMessage('msg.new', row);
  }

  /** Out of office: tell whoever writes to (or mentions) someone away, once every 12 hours per conversation. */
  private readonly awayNoticed = new Map<string, number>();
  private outOfOffice(c: ConvRow, authorId: string, mentioned: string[]): void {
    const now = Date.now();
    const targets = c.kind === 'direct' ? this.members(c.id).filter((u) => u !== authorId) : mentioned.filter((u) => u !== authorId);
    if (!targets.length) return;
    const people = new Map(this.users().map((u) => [u.id, u] as const));
    for (const uid of targets) {
      const u = people.get(uid);
      if (!u?.ooo || u.ooo.until <= now) continue;
      const key = `${c.id}:${uid}`;
      if (now - (this.awayNoticed.get(key) ?? 0) < 12 * 3600_000) continue;
      this.awayNoticed.set(key, now);
      this.notice(c.id, uid, 'away', u.ooo.delegateId ? [uid, u.ooo.delegateId] : [uid], u.ooo.message ?? undefined, u.ooo.until);
    }
  }

  /** Push every member their own copy of the conversation (unread counts differ per person). */
  private pushConv(convId: string, to?: string[]): void {
    const c = this.conv(convId);
    if (!c) return;
    const lastReply = this.lastReplyOf(convId);
    this.deliver(to ?? this.members(convId), 'conv.updated', (uid) => this.view(c, uid, lastReply));
  }

  private pushMessage(name: 'msg.new' | 'msg.updated', msg: MsgRow): void {
    const view = this.messageView(msg);
    const members = this.members(msg.conv_id);
    // polls, forms and Decisions carry each person's own answers; references what each person may open
    // and what an office-wide automation did carries its name for administrators only
    // and an away notice says less to a guest
    const own = (v: Message) => !!(v.poll || v.form || v.decision || v.ref || v.system?.kind === 'away' || v.auto?.runs.some((r) => r.sheet === null));
    this.deliver(members, name, own(view) ? (uid) => this.messageView(msg, uid) : () => view);
    // a reply also changes the parent's reply count
    if (msg.parent_id) {
      const parent = this.message(msg.parent_id);
      if (parent) { const pv = this.messageView(parent); this.deliver(members, 'msg.updated', own(pv) ? (uid) => this.messageView(parent, uid) : () => pv); }
    }
  }

  /** For integrations: an open or private Space by name. */
  spaceByName(name: string): string | null {
    const r = this.db.prepare(`SELECT id FROM conversations WHERE kind = 'space' AND deleted_at IS NULL AND name = ? COLLATE NOCASE`).get(name) as { id: string } | undefined;
    return r?.id ?? null;
  }

  /**
   * Put someone into a conversation when they are not in it. Every part of the hub that adds a person outside
   * the conversation's own operations comes through here (meeting threads, people let into a meeting, bots,
   * hand-overs), so the rule for guests is kept here and no caller can skip it: a guest comes in only when
   * `by`, the person bringing them, may bring a guest there (the same check as Add people), never when their
   * access has ended, and then with an access of its own that ends (guests.ts). No `by`, no guest.
   * False when they are not in it afterwards.
   */
  ensureMember(convId: string, userId: string, by: PublicUser | null = null): boolean {
    const c = this.conv(convId);
    if (c?.deleted_at) return false; // a deleted Space takes no one in
    if (this.isMember(convId, userId)) return true;
    const guest = this.guestsAmong([userId]).length > 0;
    const kind = c?.kind === 'space' ? 'space' : 'direct';
    if (guest && (!by || !this.guestEntry || this.guestEntry.error(kind === 'space' ? convId : 'direct', by, [userId]))) return false;
    this.addMember(convId, userId);
    if (guest) this.guestEntry!.done(convId, kind, [userId], by!);
    this.pushConv(convId);
    return true;
  }

  /** A guest back in a Direct conversation their new invite names. Only guests.ts calls this, and writes the access with it. */
  guestBack(convId: string, guestId: string): void {
    if (this.conv(convId)?.deleted_at || this.isMember(convId, guestId)) return;
    this.addMember(convId, guestId);
    this.pushConv(convId);
  }

  // ------------------------------------------------------------ lifecycle
  /** The office-wide space: created once, everyone approved is a member. */
  ensureEveryoneSpace(ownerId: string): string {
    const row = this.db.prepare('SELECT id FROM conversations WHERE everyone = 1').get() as { id: string } | undefined;
    if (row) return row.id;
    const id = ulid();
    this.db.prepare(`INSERT INTO conversations (id, kind, name, topic, private, everyone, created_by, created_at)
      VALUES (?, 'space', 'Office', 'Everyone at Dexterity. Announcements and office-wide news.', 0, 1, ?, ?)`).run(id, ownerId, Date.now());
    return id;
  }

  /** Called when a person's first device is approved. */
  /** Called when a report is made or settled (the hub tells administrators). */
  onReport: (() => void) | null = null;
  openReports(): number { return (this.db.prepare("SELECT COUNT(DISTINCT message_id) AS n FROM reports WHERE status = 'open'").get() as { n: number }).n; }

  /** A newly approved person joins the office's default Spaces. */
  joinDefaults(userId: string, spaceIds: string[]): void {
    if (this.users().find((u) => u.id === userId)?.role === 'guest') return;
    for (const id of spaceIds) {
      const c = this.conv(id);
      if (!c || c.kind !== 'space' || c.archived || this.isMember(id, userId)) continue;
      this.addMember(id, userId);
      this.pushConv(id);
    }
  }

  welcome(userId: string): void {
    // guests never join the office-wide space
    if (this.users().find((u) => u.id === userId)?.role === 'guest') return;
    const everyone = this.db.prepare('SELECT id FROM conversations WHERE everyone = 1').get() as { id: string } | undefined;
    if (!everyone) return;
    this.addMember(everyone.id, userId);
    this.pushConv(everyone.id);
  }

  // ------------------------------------------------------------ operations
  handle(op: string, me: PublicUser, d: Record<string, unknown>): unknown {
    const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max) : '');
    const isAdmin = me.role === 'owner' || me.role === 'admin';
    const knownUser = (id: unknown) => typeof id === 'string' && this.users().some((u) => u.id === id);

    switch (op) {
      case 'conv.list': {
        const rows = this.db.prepare(`SELECT c.* FROM conversations c JOIN conv_members m ON m.conv_id = c.id WHERE m.user_id = ? AND c.deleted_at IS NULL`).all(me.id) as unknown as ConvRow[];
        // a guest's list has no conversation their time in is up (name and last line are a read too)
        return this.viewMany(me.role === 'guest' ? rows.filter((c) => this.inNow(c.id, me.id)) : rows, me.id) satisfies Ops['conv.list']['res'];
      }

      case 'conv.browse': {
        if (me.role === 'guest') return [];
        const rows = this.db.prepare(`SELECT * FROM conversations c WHERE c.kind = 'space' AND c.private = 0 AND c.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM conv_members m WHERE m.conv_id = c.id AND m.user_id = ?) ORDER BY c.name COLLATE NOCASE`).all(me.id) as unknown as ConvRow[];
        return rows.map((c) => this.view(c, me.id));
      }

      case 'conv.fork': {
        if (me.role === 'guest') throw new MsgError('Guests cannot create Spaces.');
        const src = this.visibleMessage(d.messageId, me.id);
        if (src.parent_id) throw new MsgError('Start a new Space from the message that began the side-track.');
        if (isSealed(src.body)) throw new MsgError('Encrypted Direct messages stay between the people in them and cannot start a Space.');
        const replies = this.db.prepare('SELECT * FROM messages WHERE parent_id = ? AND deleted = 0 ORDER BY created_at LIMIT 200').all(src.id) as unknown as MsgRow[];
        // everyone in the thread joins, plus whoever was chosen
        const people = new Set<string>([src.author_id, ...replies.map((r) => r.author_id), ...(Array.isArray(d.members) ? d.members.filter((x): x is string => typeof x === 'string') : [])]);
        people.delete(me.id);
        // guests who wrote in the thread come along only when this person may bring guests into a Space
        for (const g of this.guestsAmong([...people])) if (this.guestEntry?.error(null, me, [g])) people.delete(g);
        const conv = this.handle('conv.create', me, { kind: 'space', name: d.name, private: d.private === true, members: [...people] }) as Conversation;
        const c = this.memberConv(conv.id, me.id);
        const stamp = `${Date.now().toString(36)}-${src.id}`;
        const copy = (r: MsgRow, parent: string | undefined) => {
          const forwarded = JSON.stringify({ authorId: r.author_id, convId: r.conv_id, messageId: r.id, createdAt: r.created_at });
          return this.sendAs(me, c, r.body, parent, this.files.forMessage(r.id).map((f) => f.id), `fork-${stamp}-${r.id}`, { forwarded, skipFileCheck: true });
        };
        const head = copy(src, undefined);
        for (const r of replies) if (!isSealed(r.body)) copy(r, head.id);
        return this.view(this.memberConv(conv.id, me.id), me.id) satisfies Ops["conv.fork"]["res"];
      }

      case 'conv.create': {
        const others = Array.isArray(d.members) ? [...new Set(d.members.filter(knownUser) as string[])].filter((x) => x !== me.id) : [];
        if (me.role === 'guest') {
          // guests can message people they already share a Space with, but not create Spaces
          if (d.kind !== 'direct') throw new MsgError('Guests cannot create Spaces.');
          const shared = new Set((this.db.prepare('SELECT DISTINCT b.user_id FROM conv_members a JOIN conv_members b ON a.conv_id = b.conv_id WHERE a.user_id = ?').all(me.id) as Array<{ user_id: string }>).map((r) => r.user_id));
          if (others.some((u) => !shared.has(u))) throw new MsgError('Guests can message people from their Spaces only.');
        }
        if (d.kind === 'direct') {
          if (!others.length) throw new MsgError('Choose at least one person.');
          if (others.length > 49) throw new MsgError('A Direct conversation can have up to 50 people. Create a Space instead.');
          const key = [me.id, ...others].sort().join(',');
          const existing = this.db.prepare('SELECT * FROM conversations WHERE direct_key = ?').get(key) as ConvRow | undefined;
          // a guest taken out of it does not open it again (its last line would come with it); only a new invite does that
          if (existing && me.role === 'guest' && !this.inNow(existing.id, me.id)) throw new MsgError('Your access to this conversation has ended.');
          if (existing) return this.view(existing, me.id);
          if (me.role === 'guest' && this.otherCompany(me.id, others)) throw new MsgError(OTHER_COMPANY);
          // someone from the office starting a conversation with a guest in it: as for inviting a guest to a one-to-one
          const directGuests = me.role === 'guest' ? [] : this.guestsAmong(others);
          const no = directGuests.length ? this.guestEntry?.error('direct', me, directGuests) : null;
          if (no) throw new MsgError(no);
          const id = ulid();
          this.db.prepare(`INSERT INTO conversations (id, kind, private, direct_key, created_by, created_at) VALUES (?, 'direct', 1, ?, ?, ?)`).run(id, key, me.id, Date.now());
          for (const u of [me.id, ...others]) this.addMember(id, u);
          // the guest's place in it ends with the rest of their access
          if (directGuests.length) this.guestEntry?.done(id, 'direct', directGuests, me);
          this.pushConv(id);
          return this.view(this.conv(id)!, me.id);
        }
        const name = str(d.name, 60);
        if (!name) throw new MsgError('Give the Space a name.');
        const taken = this.db.prepare(`SELECT 1 FROM conversations WHERE kind = 'space' AND name = ? COLLATE NOCASE`).get(name);
        if (taken) throw new MsgError('A Space with that name already exists.');
        // a guest in a new Space: what inviting a guest to a Space needs
        const newGuests = this.guestsAmong(others);
        const refused = newGuests.length ? this.guestEntry?.error(null, me, newGuests) : null;
        if (refused) throw new MsgError(refused);
        const id = ulid();
        const topic = str(d.topic, 240) || null;
        // the project number is a field; an app from before it was one sends none, and the number is read from what it typed
        const given = cleanProject(d.project);
        if (!given.ok) throw new MsgError('A project number looks like P-12513.');
        const project = d.project === undefined ? projectFromText(name, topic).project : given.project;
        // a new project group: only its owner and admins @everyone (a plain group, as before: anyone)
        this.db.prepare(`INSERT INTO conversations (id, kind, name, topic, private, created_by, created_at, project, mention_policy) VALUES (?, 'space', ?, ?, ?, ?, ?, ?, ?)`)
          .run(id, name, topic, d.private === true ? 1 : 0, me.id, Date.now(), project, project ? 'moderators' : 'everyone');
        for (const u of [me.id, ...others]) this.addMember(id, u);
        if (newGuests.length) this.guestEntry?.done(id, 'space', newGuests, me);
        this.pushConv(id);
        return this.view(this.conv(id)!, me.id);
      }

      case 'conv.join': {
        if (me.role === 'guest') throw new MsgError('Guests can only use the Spaces they were invited to.');
        const c = typeof d.convId === 'string' ? this.conv(d.convId) : undefined;
        if (!c || c.kind !== 'space' || c.deleted_at || (c.private && !this.isMember(c.id, me.id))) throw new MsgError('Space not found.');
        const was = this.isMember(c.id, me.id);
        this.addMember(c.id, me.id);
        this.pushConv(c.id);
        if (!was && !c.everyone) this.notice(c.id, me.id, 'joined', [me.id]);
        return this.view(c, me.id);
      }

      case 'conv.leave': {
        const c = this.requireMember(String(d.convId), me.id);
        if (c.everyone) throw new MsgError('Everyone stays in the Office space.');
        if (c.kind === 'direct' && this.members(c.id).length <= 2) throw new MsgError('You can mute a Direct conversation, but not leave it.');
        const before = this.members(c.id);
        // an owner who leaves hands the Space on: to its longest-standing admin, else its longest-standing member from the office
        let heir: string | null = null;
        if (c.kind === 'space' && c.created_by === me.id) {
          heir = this.heirOf(c.id, me.id);
          if (!heir && before.length > 1) throw new MsgError('Only guests would be left here. Archive the Space, or add a colleague before you leave.');
        }
        this.db.prepare('DELETE FROM conv_members WHERE conv_id = ? AND user_id = ?').run(c.id, me.id);
        if (heir) this.handOn(c.id, heir);
        this.deliver([me.id], 'conv.removed', () => ({ convId: c.id }));
        this.pushConv(c.id, before.filter((u) => u !== me.id));
        this.notice(c.id, me.id, 'left', [me.id]);
        if (heir) this.notice(c.id, me.id, 'owner', [heir]);
        this.guestOut(c.id, [me.id], me.id);
        return { ok: true };
      }

      case 'msg.report': {
        const msg = typeof d.messageId === 'string' ? this.message(d.messageId) : undefined;
        if (!msg || msg.deleted) throw new MsgError('Message not found.');
        this.requireMember(msg.conv_id, me.id);
        if (msg.author_id === me.id) throw new MsgError('You cannot report your own message.');
        const reason = str(d.reason, 300);
        if (!reason) throw new MsgError('Say what is wrong with it.');
        const sealed = isSealed(msg.body);
        const quote = typeof d.quote === 'string' ? d.quote.slice(0, 4000) : '';
        const text = sealed ? quote : msg.body.slice(0, 4000);
        try {
          this.db.prepare('INSERT INTO reports (id, message_id, conv_id, author_id, reporter_id, reason, text, quoted, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(ulid(), msg.id, msg.conv_id, msg.author_id, me.id, reason, text, sealed ? 1 : 0, Date.now());
        } catch { throw new MsgError('You have already reported this message.'); }
        this.onReport?.();
        return { ok: true } satisfies Ops['msg.report']['res'];
      }

      case 'admin.reports.list': {
        if (!isAdmin) throw new MsgError('Only administrators can do that.');
        const rows = this.db.prepare(`SELECT r.*, c.name AS conv_name, c.kind AS conv_kind FROM reports r JOIN conversations c ON c.id = r.conv_id ${d.status === 'all' ? '' : "WHERE r.status = 'open'"} ORDER BY r.created_at DESC LIMIT 200`).all() as unknown as ReportRow[];
        return rows.map(toReport) satisfies Ops['admin.reports.list']['res'];
      }

      case 'admin.reports.resolve': {
        if (!isAdmin) throw new MsgError('Only administrators can do that.');
        const r = this.db.prepare(`SELECT r.*, c.name AS conv_name, c.kind AS conv_kind FROM reports r JOIN conversations c ON c.id = r.conv_id WHERE r.id = ?`).get(String(d.id ?? '')) as ReportRow | undefined;
        if (!r) throw new MsgError('Report not found.');
        const status = d.action === 'remove' ? 'removed' : 'dismissed';
        if (status === 'removed') {
          const msg = this.message(r.message_id);
          if (msg && !msg.deleted) {
            this.beforeChange?.(msg, 'delete', me.id);
            this.db.prepare('UPDATE messages SET deleted = 1, pinned = 0, edited_at = ?, removed_by = ?, removed_reason = ? WHERE id = ?').run(Date.now(), me.id, str(d.reason, 200) || r.reason, msg.id);
            for (const t of ['reactions', 'mentions']) this.db.prepare(`DELETE FROM ${t} WHERE message_id = ?`).run(msg.id);
            this.unindex(msg.id);
            const row = this.message(msg.id)!;
            this.pushMessage('msg.updated', row);
            if (!row.parent_id) this.pushConv(row.conv_id);
          }
        }
        // every report of the same message is settled together
        this.db.prepare(`UPDATE reports SET status = ?, resolved_by = ?, resolved_at = ? WHERE message_id = ? AND status = 'open'`).run(status, me.id, Date.now(), r.message_id);
        this.onReport?.();
        return toReport({ ...r, status, resolved_by: me.id, resolved_at: Date.now() }) satisfies Ops['admin.reports.resolve']['res'];
      }

      case 'conv.toSpace': {
        const c = this.requireMember(String(d.convId), me.id);
        if (c.kind !== 'direct' || this.members(c.id).length < 3) throw new MsgError('Only group conversations can become a Space.');
        if (me.role === 'guest') throw new MsgError('Guests cannot create Spaces.');
        const name = str(d.name, 60);
        if (!name) throw new MsgError('Give the Space a name.');
        // a Space with a guest in it, owned by whoever converts it: as for making a Space with a guest in it
        const inside = this.guestsAmong(this.members(c.id));
        const refused = inside.length ? this.guestEntry?.error(null, me, inside) : null;
        if (refused) throw new MsgError(refused);
        this.db.prepare("UPDATE conversations SET kind = 'space', private = 1, name = ?, created_by = ? WHERE id = ?").run(name, me.id, c.id);
        if (inside.length) this.guestEntry?.done(c.id, 'space', inside, me);
        this.pushConv(c.id);
        this.notice(c.id, me.id, 'renamed', [], name);
        return this.view(this.conv(c.id)!, me.id);
      }

      case 'conv.removeMember': {
        const c = this.requireMember(String(d.convId), me.id);
        if (c.kind !== 'space' || c.everyone) throw new MsgError('People can only be removed from Spaces.');
        if (!this.isModerator(c, me)) throw new MsgError('Only the Space\'s moderators can remove people.');
        const uid = String(d.userId ?? '');
        if (uid === me.id) throw new MsgError('Leave the Space instead.');
        if (!this.isMember(c.id, uid)) throw new MsgError('They are not in this Space.');
        if (uid === c.created_by && me.role !== 'owner' && me.role !== 'admin') throw new MsgError('The owner of a Space cannot be removed from it.');
        const before = this.members(c.id);
        // an owner who is removed hands the Space on, as when they leave
        const heir = uid === c.created_by ? this.heirOf(c.id, uid) : null;
        if (uid === c.created_by && !heir) throw new MsgError('Only guests would be left here. Add a colleague, or archive the Space, before removing its owner.');
        this.db.prepare('DELETE FROM conv_members WHERE conv_id = ? AND user_id = ?').run(c.id, uid);
        if (heir) this.handOn(c.id, heir);
        this.deliver([uid], 'conv.removed', () => ({ convId: c.id }));
        this.pushConv(c.id, before.filter((u) => u !== uid));
        this.notice(c.id, me.id, 'removed', [uid]);
        if (heir) this.notice(c.id, me.id, 'owner', [heir]);
        this.guestOut(c.id, [uid], me.id);
        return this.view(this.conv(c.id)!, me.id);
      }

      case 'conv.addMembers': {
        const c = this.requireMember(String(d.convId), me.id);
        if (c.everyone) throw new MsgError('Everyone is already in the Office space.');
        if (me.role === 'guest') throw new MsgError('Guests cannot add people.');
        if (c.kind === 'direct') throw new MsgError('Start a new Direct conversation or a Space to include more people.');
        if (c.archived) throw new MsgError('This Space is archived. Restore it before adding anyone.');
        if (c.add_policy === 'moderators' && !this.isModerator(c, me)) throw new MsgError('Only the owner and admins of this Space add people to it.');
        const ids = Array.isArray(d.userIds) ? (d.userIds.filter(knownUser) as string[]) : [];
        const fresh = [...new Set(ids)].filter((u) => !this.isMember(c.id, u));
        // a guest comes into a Space the way an invite would bring them: by someone who may invite guests to it
        const newGuests = this.guestsAmong(fresh);
        const refused = newGuests.length ? this.guestEntry?.error(c.id, me, newGuests) : null;
        if (refused) throw new MsgError(refused);
        for (const u of ids) this.addMember(c.id, u);
        if (newGuests.length) this.guestEntry?.done(c.id, 'space', newGuests, me);
        this.pushConv(c.id);
        if (fresh.length) this.notice(c.id, me.id, 'added', fresh);
        return this.view(c, me.id);
      }

      case 'conv.update': {
        const c = this.requireMember(String(d.convId), me.id);
        if (c.kind !== 'space') throw new MsgError('Only Spaces have a name and topic.');
        if (!this.isModerator(c, me)) throw new MsgError('Only the person who created this Space, a moderator or an administrator can change it.');
        const name = d.name !== undefined ? str(d.name, 60) : c.name;
        if (!name) throw new MsgError('A Space needs a name.');
        const topic = d.topic === undefined ? c.topic : d.topic === null ? null : str(d.topic, 240) || null;
        if (name.toLowerCase() !== (c.name ?? '').toLowerCase() && this.db.prepare(`SELECT 1 FROM conversations WHERE kind = 'space' AND name = ? COLLATE NOCASE AND id != ?`).get(name, c.id)) throw new MsgError('A Space with that name already exists.');
        // open or closed: the owner's choice (the Office space is always open)
        const priv = typeof d.private === 'boolean' && !c.everyone ? (d.private ? 1 : 0) : c.private;
        if (priv !== c.private && !this.owns(c, me)) throw new MsgError('Only the owner of this Space or an administrator can open or close it.');
        const given = cleanProject(d.project);
        if (!given.ok) throw new MsgError('A project number looks like P-12513.');
        // an app from before the field sends none: a Space that has no number yet takes one typed into its name or description
        const project = c.everyone ? null : d.project === undefined ? c.project ?? projectFromText(name, topic).project : given.project;
        this.db.prepare('UPDATE conversations SET name = ?, topic = ?, private = ?, project = ? WHERE id = ?').run(name, topic, priv, project, c.id);
        this.pushConv(c.id);
        if (name !== c.name) this.notice(c.id, me.id, 'renamed', [], name);
        if (topic !== c.topic) this.notice(c.id, me.id, 'described', [], topic ?? undefined);
        if (priv !== c.private) this.notice(c.id, me.id, priv ? 'closed' : 'opened', []);
        return this.view(this.conv(c.id)!, me.id);
      }

      case 'conv.read': {
        const c = this.requireMember(String(d.convId), me.id);
        const msg = typeof d.messageId === 'string' ? this.message(d.messageId) : undefined;
        if (!msg || msg.conv_id !== c.id) throw new MsgError('Message not found.');
        const cur = (this.db.prepare('SELECT last_read_id FROM conv_members WHERE conv_id = ? AND user_id = ?').get(c.id, me.id) as { last_read_id: string | null }).last_read_id;
        // read at the conversation's newest message: its side-track replies after it are read too (they show
        // on their parent's reply count there). Apps from before replies counted send only that message.
        let upTo = msg.id;
        // `exact` (Mark read on one notification): up to that message only. Apps from before it send no flag.
        if (d.exact !== true && !msg.parent_id && !this.db.prepare('SELECT 1 FROM messages WHERE conv_id = ? AND parent_id IS NULL AND id > ? LIMIT 1').get(c.id, msg.id)) {
          const reply = this.db.prepare('SELECT MAX(id) AS id FROM messages INDEXED BY idx_messages_conv_id WHERE conv_id = ? AND id > ? AND parent_id IS NOT NULL').get(c.id, msg.id) as { id: string | null };
          if (reply.id) upTo = reply.id;
        }
        if (!cur || upTo > cur) {
          this.db.prepare('UPDATE conv_members SET last_read_id = ? WHERE conv_id = ? AND user_id = ?').run(upTo, c.id, me.id);
          // read receipts for everyone, refreshed unread counts for the reader's other devices
          const share = this.receiptsOn(me.id);
          this.deliver(this.members(c.id).filter((u) => u === me.id || (share && this.receiptsOn(u))), 'read', () => ({ convId: c.id, userId: me.id, messageId: upTo }));
          this.pushConv(c.id, [me.id]);
        }
        return this.view(c, me.id);
      }

      case 'conv.delivered': {
        // a device of mine received these messages: each item moves my "delivered up to" mark on, never
        // back. Only the people who wrote the messages it covers are told (not every member of a big Space).
        const items = Array.isArray(d.items) ? d.items.slice(0, 300) : [];
        for (const it of items as Array<Record<string, unknown>>) {
          if (!it || typeof it !== 'object' || typeof it.convId !== 'string' || typeof it.messageId !== 'string') continue;
          const row = this.db.prepare('SELECT last_delivered_id FROM conv_members WHERE conv_id = ? AND user_id = ?').get(it.convId, me.id) as { last_delivered_id: string | null } | undefined;
          if (!row) continue;
          const msg = this.message(it.messageId);
          if (!msg || msg.conv_id !== it.convId || msg.id <= (row.last_delivered_id ?? '')) continue;
          const writers = (this.db.prepare(`SELECT DISTINCT author_id FROM (SELECT author_id FROM messages WHERE conv_id = ? AND id > ? AND id <= ? AND system IS NULL
            ORDER BY id DESC LIMIT 200) WHERE author_id != ?`).all(msg.conv_id, row.last_delivered_id ?? '', msg.id, me.id) as Array<{ author_id: string }>).map((r) => r.author_id);
          this.db.prepare('UPDATE conv_members SET last_delivered_id = ? WHERE conv_id = ? AND user_id = ?').run(msg.id, msg.conv_id, me.id);
          if (writers.length) this.deliver(writers, 'delivered', () => ({ convId: msg.conv_id, userId: me.id, messageId: msg.id }));
        }
        return { ok: true } satisfies Ops['conv.delivered']['res'];
      }

      case 'conv.mute': {
        const c = this.requireMember(String(d.convId), me.id);
        const until = d.muted === true && typeof d.until === 'number' && d.until > Date.now() ? Math.floor(d.until) : null;
        this.db.prepare('UPDATE conv_members SET muted = ?, muted_until = ? WHERE conv_id = ? AND user_id = ?').run(d.muted === true ? 1 : 0, until, c.id, me.id);
        this.pushConv(c.id, [me.id]);
        return this.view(c, me.id);
      }

      case 'conv.notify': {
        const c = this.requireMember(String(d.convId), me.id);
        if (d.level !== 'all' && d.level !== 'mentions' && d.level !== 'none') throw new MsgError('Choose Everything, Mentions and replies only, or Nothing.');
        this.db.prepare('UPDATE conv_members SET notify = ? WHERE conv_id = ? AND user_id = ?').run(d.level, c.id, me.id);
        this.pushConv(c.id, [me.id]);
        return this.view(c, me.id) satisfies Ops['conv.notify']['res'];
      }

      case 'conv.organise': {
        const c = this.requireMember(String(d.convId), me.id);
        if (d.pinned !== undefined) {
          if (d.pinned === true) {
            const n = (this.db.prepare('SELECT COUNT(*) AS n FROM conv_members WHERE user_id = ? AND pinned_at IS NOT NULL').get(me.id) as { n: number }).n;
            if (n >= 100) throw new MsgError('You can pin up to 100 conversations.');
          }
          this.db.prepare('UPDATE conv_members SET pinned_at = ? WHERE conv_id = ? AND user_id = ?').run(d.pinned === true ? Date.now() : null, c.id, me.id);
        }
        if (d.section !== undefined) this.db.prepare('UPDATE conv_members SET section = ? WHERE conv_id = ? AND user_id = ?').run(str(d.section, 40) || null, c.id, me.id);
        this.pushConv(c.id, [me.id]);
        return this.view(c, me.id);
      }

      case 'conv.delete': {
        const c = typeof d.convId === 'string' ? this.conv(d.convId) : undefined;
        // only from inside: the owner, or an administrator of the office who is in the Space
        if (!c || c.deleted_at || !this.isMember(c.id, me.id)) throw new MsgError('Conversation not found.');
        if (c.kind !== 'space' || c.everyone) throw new MsgError('Only Spaces can be deleted.');
        if (!this.owns(c, me)) throw new MsgError('Only the owner of this Space or an administrator can delete it.');
        this.notice(c.id, me.id, 'deleted', []);
        // hidden, not erased: messages, files, pins and the rest stay as they are; the people in it are kept with it and taken out of the live list
        const rows = this.db.prepare('SELECT * FROM conv_members WHERE conv_id = ? ORDER BY joined_at').all(c.id) as Array<{ user_id: string }>;
        this.db.exec('BEGIN');
        try {
          this.db.prepare('UPDATE conversations SET deleted_at = ?, deleted_by = ?, deleted_members = ? WHERE id = ?').run(Date.now(), me.id, JSON.stringify(rows), c.id);
          this.db.prepare('DELETE FROM conv_members WHERE conv_id = ?').run(c.id);
          this.db.exec('COMMIT');
        } catch (err) { this.db.exec('ROLLBACK'); throw err; }
        this.deliver(rows.map((r) => r.user_id), 'conv.removed', () => ({ convId: c.id }));
        this.audit(me.id, 'conv.delete', c.id, { name: c.name, members: rows.length });
        for (const f of this.onDeleted) f(c.id);
        this.guestOut(c.id, rows.map((r) => String(r.user_id)), me.id, true);
        return { ok: true } satisfies Ops['conv.delete']['res'];
      }

      case 'conv.restore': {
        const c = typeof d.convId === 'string' ? this.conv(d.convId) : undefined;
        if (!c || !this.mayListDeleted(c, me)) throw new MsgError('Conversation not found.');
        if (!this.mayRestoreDeleted(c, me)) throw new MsgError('Only the owner of this Space or an administrator can restore it.');
        let rows: Array<Record<string, string | number | null>> = [];
        try { rows = JSON.parse(c.deleted_members ?? '[]') as typeof rows; } catch { /* nobody to put back */ }
        const cols = new Set((this.db.prepare('PRAGMA table_info(conv_members)').all() as Array<{ name: string }>).map((x) => x.name));
        let heir: string | null = null;
        this.db.exec('BEGIN');
        try {
          for (const r of rows) {
            const who = this.db.prepare('SELECT role FROM users WHERE id = ?').get(String(r.user_id)) as { role: string } | undefined;
            if (!who) continue;
            // a guest whose access to it has ended or run out since does not come back with it
            if (who.role === 'guest' && !this.guestAllowed(c.id, String(r.user_id))) continue;
            // nor does someone made a guest who was in an open Space only by being from the office
            if (who.role === 'guest' && !c.private && !this.addedByName(c, String(r.user_id), Number(r.joined_at))) continue;
            const keys = Object.keys(r).filter((k) => cols.has(k));
            // the list is as it was when the Space was deleted: someone made a guest (or an integration) since comes back in it,
            // not as its admin
            const plain = who.role === 'guest' || who.role === 'bot';
            this.db.prepare(`INSERT OR IGNORE INTO conv_members (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map((k) => (k === 'moderator' && plain ? 0 : r[k])));
          }
          // and its owner, made a guest while it was deleted, owns it no longer: it passes on as when an owner becomes a guest
          const maker = this.db.prepare('SELECT role FROM users WHERE id = ?').get(c.created_by) as { role: string } | undefined;
          if (!c.everyone && maker?.role === 'guest') {
            heir = this.heirOf(c.id, c.created_by);
            if (heir) this.handOn(c.id, heir);
          }
          this.db.prepare('UPDATE conversations SET deleted_at = NULL, deleted_by = NULL, deleted_members = NULL WHERE id = ?').run(c.id);
          this.db.exec('COMMIT');
        } catch (err) { this.db.exec('ROLLBACK'); throw err; }
        this.pushConv(c.id);
        this.notice(c.id, me.id, 'undeleted', []);
        if (heir) this.notice(c.id, me.id, 'owner', [heir]);
        for (const f of this.onRestored) f(c.id);
        this.audit(me.id, 'conv.restore', c.id, { name: c.name, members: rows.length });
        // an administrator who restores a Space they are not in gets it back for its people, not a look inside
        const back = this.view(this.conv(c.id)!, me.id);
        return (this.isMember(c.id, me.id) ? back : { ...back, lastMessage: null }) satisfies Ops['conv.restore']['res'];
      }

      case 'conv.deleted.list': {
        if (me.role === 'guest' || me.role === 'bot') return [] satisfies Ops['conv.deleted.list']['res'];
        const rows = this.db.prepare('SELECT * FROM conversations WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC').all() as unknown as ConvRow[];
        return rows.filter((c) => this.mayListDeleted(c, me)).map((c) => this.deletedView(c, me)) satisfies Ops['conv.deleted.list']['res'];
      }

      case 'conv.deleted.messages': {
        const c = this.deletedConv(d.convId, me);
        const limit = typeof d.limit === 'number' ? Math.max(1, Math.min(200, Math.floor(d.limit))) : 60;
        const before = typeof d.before === 'string' ? d.before : '~';
        const parent = typeof d.parentId === 'string' ? d.parentId : null;
        const rows = (parent
          ? this.db.prepare('SELECT * FROM messages WHERE conv_id = ? AND parent_id = ? AND id < ? ORDER BY id DESC LIMIT ?').all(c.id, parent, before, limit + 1)
          : this.db.prepare('SELECT * FROM messages WHERE conv_id = ? AND parent_id IS NULL AND id < ? ORDER BY id DESC LIMIT ?').all(c.id, before, limit + 1)) as unknown as MsgRow[];
        return { messages: rows.slice(0, limit).reverse().map((r) => this.messageView(r, me.id)), hasMore: rows.length > limit } satisfies Ops['conv.deleted.messages']['res'];
      }

      case 'conv.deleted.files': {
        const c = this.deletedConv(d.convId, me);
        return this.files.inConversation(c.id, '~', 500) satisfies Ops['conv.deleted.files']['res'];
      }

      case 'conv.archive': {
        const c = this.requireMember(String(d.convId), me.id);
        if (c.kind !== 'space' || c.everyone) throw new MsgError('Only Spaces can be archived.');
        if (!this.owns(c, me)) throw new MsgError(d.archived === true ? 'Only the owner of this Space or an administrator can archive it.' : 'Only the owner of this Space or an administrator can restore it.');
        const archived = d.archived === true ? 1 : 0;
        this.db.prepare('UPDATE conversations SET archived = ? WHERE id = ?').run(archived, c.id);
        this.pushConv(c.id);
        if (archived !== c.archived) this.notice(c.id, me.id, archived ? 'archived' : 'restored', []);
        return this.view(this.conv(c.id)!, me.id);
      }

      case 'conv.transfer': {
        const c = this.requireMember(String(d.convId), me.id);
        if (c.kind !== 'space' || c.everyone) throw new MsgError('Only Spaces have an owner to change.');
        if (!this.owns(c, me)) throw new MsgError('Only the owner of this Space or an administrator can hand it to someone else.');
        const uid = String(d.userId ?? '');
        const to = this.users().find((u) => u.id === uid);
        if (!to || !this.isMember(c.id, uid)) throw new MsgError('Choose someone in this Space.');
        if (to.role === 'guest' || to.role === 'bot') throw new MsgError('A Space is owned by someone from the office.');
        if (uid === c.created_by) return this.view(c, me.id);
        // the owner before stays on as an admin (when still in the Space)
        this.db.prepare('UPDATE conv_members SET moderator = 1 WHERE conv_id = ? AND user_id = ?').run(c.id, c.created_by);
        this.db.prepare('UPDATE conv_members SET moderator = 0 WHERE conv_id = ? AND user_id = ?').run(c.id, uid);
        this.db.prepare('UPDATE conversations SET created_by = ? WHERE id = ?').run(uid, c.id);
        this.pushConv(c.id);
        this.notice(c.id, me.id, 'owner', [uid]);
        return this.view(this.conv(c.id)!, me.id) satisfies Ops['conv.transfer']['res'];
      }

      case 'conv.settings': {
        const c = this.requireMember(String(d.convId), me.id);
        if (c.kind !== 'space') throw new MsgError('Only Spaces have these settings.');
        if (!this.isModerator(c, me)) throw new MsgError('Only the person who created this Space, a moderator or an administrator can change it.');
        // everything asked for is checked first, then written together: a refused list of admins changes nothing else
        let promoted: string[] = [];
        let demoted: string[] = [];
        let want: Set<string> | null = null;
        // a value the hub does not know is refused by name, never skipped while the rest is saved
        for (const field of POLICY_FIELDS) {
          if (d[field] !== undefined && d[field] !== 'everyone' && d[field] !== 'moderators') throw new MsgError(`Nothing was changed: ${field} must be "everyone" or "moderators".`);
        }
        if (d.findable !== undefined && typeof d.findable !== 'boolean') throw new MsgError('Nothing was changed: findable must be true or false.');
        // found by name and asked to join: the owner's choice, as open or closed is (the Office space is never closed)
        if (typeof d.findable === 'boolean' && (d.findable ? 1 : 0) !== (c.findable ?? 0)) {
          if (c.everyone) throw new MsgError('Nothing was changed: the Office space is open to everyone.');
          if (!this.owns(c, me)) throw new MsgError('Nothing was changed: only the owner of this Space or an administrator decides whether it can be found and asked to join.');
        }
        if (d.moderators !== undefined && (!Array.isArray(d.moderators) || d.moderators.some((x) => typeof x !== 'string'))) throw new MsgError('Nothing was changed: moderators must be a list of people.');
        if (Array.isArray(d.moderators)) {
          // admins are members from the office: never a guest, an integration or someone outside the Space
          const people = new Map(this.users().map((u) => [u.id, u] as const));
          const members = new Set(this.members(c.id));
          want = new Set(d.moderators.filter((x): x is string => typeof x === 'string' && x !== c.created_by));
          for (const u of want) {
            const p = people.get(u);
            if (!members.has(u) || !p) throw new MsgError('Only people in this Space can be its admins.');
            if (p.role === 'guest') throw new MsgError('A guest cannot be an admin of a Space.');
            if (p.role === 'bot') throw new MsgError('An integration cannot be an admin of a Space.');
          }
          const had = new Set((this.db.prepare('SELECT user_id FROM conv_members WHERE conv_id = ? AND moderator = 1').all(c.id) as Array<{ user_id: string }>).map((r) => r.user_id));
          const wanted = want;
          promoted = [...wanted].filter((u) => !had.has(u));
          demoted = [...had].filter((u) => !wanted.has(u));
        }
        this.db.exec('BEGIN');
        try {
          for (const field of POLICY_FIELDS) {
            const v = d[field];
            if (v === 'everyone' || v === 'moderators') this.db.prepare(`UPDATE conversations SET ${POLICY_COLUMN[field]} = ? WHERE id = ?`).run(v, c.id);
          }
          if (typeof d.findable === 'boolean') this.db.prepare('UPDATE conversations SET findable = ? WHERE id = ?').run(d.findable ? 1 : 0, c.id);
          if (want) {
            this.db.prepare('UPDATE conv_members SET moderator = 0 WHERE conv_id = ?').run(c.id);
            for (const u of want) this.db.prepare('UPDATE conv_members SET moderator = 1 WHERE conv_id = ? AND user_id = ?').run(c.id, u);
          }
          this.db.exec('COMMIT');
        } catch (err) { this.db.exec('ROLLBACK'); throw err; }
        this.pushConv(c.id);
        if (promoted.length) this.notice(c.id, me.id, 'promoted', promoted);
        if (demoted.length) this.notice(c.id, me.id, 'demoted', demoted);
        return this.view(this.conv(c.id)!, me.id);
      }

      case 'msg.list': {
        const c = this.requireMember(String(d.convId), me.id);
        const limit = typeof d.limit === 'number' ? Math.max(1, Math.min(200, Math.floor(d.limit))) : 60;
        const before = typeof d.before === 'string' ? d.before : '~';
        const parent = typeof d.parentId === 'string' ? d.parentId : null;
        const rows = (parent
          ? this.db.prepare('SELECT * FROM messages WHERE conv_id = ? AND parent_id = ? AND id < ? ORDER BY id DESC LIMIT ?').all(c.id, parent, before, limit + 1)
          : this.db.prepare('SELECT * FROM messages WHERE conv_id = ? AND parent_id IS NULL AND id < ? ORDER BY id DESC LIMIT ?').all(c.id, before, limit + 1)) as unknown as MsgRow[];
        const hasMore = rows.length > limit;
        return { messages: rows.slice(0, limit).reverse().map((r) => this.messageView(r, me.id)), hasMore } satisfies Ops['msg.list']['res'];
      }

      case 'file.list': {
        const c = this.requireMember(String(d.convId), me.id);
        const limit = typeof d.limit === 'number' ? Math.max(1, Math.min(200, Math.floor(d.limit))) : 100;
        return this.files.inConversation(c.id, typeof d.before === 'string' ? d.before : '~', limit);
      }

      case 'msg.pins': {
        const c = this.requireMember(String(d.convId), me.id);
        return (this.db.prepare('SELECT * FROM messages WHERE conv_id = ? AND pinned = 1 AND deleted = 0 ORDER BY id DESC LIMIT 50').all(c.id) as unknown as MsgRow[]).map((r) => this.messageView(r, me.id));
      }

      case 'activity.list': {
        const kind = d.kind === 'mentions' || d.kind === 'replies' ? d.kind : 'all';
        const before = typeof d.before === 'string' ? d.before.slice(0, 40) : null;
        const since = Date.now() - 60 * 86400_000;
        const mentionCond = `(mn.user_id IS NOT NULL OR m.body LIKE '%<@all>%')`;
        // (+r.author_id: look the side-track up by its parent, not through everything this person wrote)
        const replyCond = `(m.parent_id IS NOT NULL AND (EXISTS (SELECT 1 FROM messages p WHERE p.id = m.parent_id AND p.author_id = ?)
          OR EXISTS (SELECT 1 FROM messages r WHERE r.parent_id = m.parent_id AND +r.author_id = ? AND r.id < m.id)))`;
        const cond = kind === 'mentions' ? mentionCond : kind === 'replies' ? replyCond : `(${mentionCond} OR ${replyCond})`;
        const replyArgs = kind === 'mentions' ? [] : [me.id, me.id];
        // newest first through the message ids (they start with the time they were sent, so the
        // id bound keeps to the 60 days), stopping at a page, rather than sorting all of them
        const rows = this.db.prepare(`SELECT m.id, mn.user_id AS mentioned FROM messages m
          CROSS JOIN conv_members cm ON cm.conv_id = m.conv_id AND cm.user_id = ?
          LEFT JOIN mentions mn ON mn.message_id = m.id AND mn.user_id = ?
          WHERE m.id > ? AND m.deleted = 0 AND m.system IS NULL AND m.author_id != ? AND m.created_at > ? AND ${cond} ${before ? 'AND m.id < ?' : ''}
          ORDER BY m.id DESC LIMIT 41`).all(me.id, me.id, idFrom(since), me.id, since, ...replyArgs, ...(before ? [before] : [])) as Array<{ id: string; mentioned: string | null }>;
        const items = rows.slice(0, 40).map((r) => {
          const row = this.message(r.id)!;
          const mention = !!r.mentioned || row.body.includes('<@all>');
          return { kind: (mention ? 'mention' : 'reply') as 'mention' | 'reply', message: this.messageView(row, me.id) };
        });
        return { items, hasMore: rows.length > 40 } satisfies Ops['activity.list']['res'];
      }

      case 'activity.tracks': {
        // count every side-track once (through its replies), then keep the ones this person is in
        const rows = this.db.prepare(`SELECT p.id, g.last, g.n FROM
          (SELECT parent_id AS id, MAX(created_at) AS last, COUNT(*) AS n FROM messages INDEXED BY idx_messages_parent
            WHERE parent_id IS NOT NULL AND deleted = 0 GROUP BY parent_id) g
          CROSS JOIN messages p ON p.id = g.id
          CROSS JOIN conv_members cm ON cm.conv_id = p.conv_id AND cm.user_id = ?
          WHERE p.deleted = 0 AND (p.author_id = ? OR EXISTS (SELECT 1 FROM messages x WHERE x.parent_id = p.id AND +x.author_id = ?))
          ORDER BY g.last DESC LIMIT 40`).all(me.id, me.id, me.id) as Array<{ id: string; last: number; n: number }>;
        return rows.map((r) => ({ parent: this.messageView(this.message(r.id)!, me.id), lastReplyAt: r.last, replyCount: r.n })) satisfies Ops['activity.tracks']['res'];
      }

      case 'msg.get': {
        const v = typeof d.messageId === 'string' ? this.messageFor(d.messageId, me.id) : null;
        if (!v || v.deleted) throw new MsgError('Message not found.');
        return v satisfies Ops['msg.get']['res'];
      }

      case 'people.common': {
        const other = String(d.userId ?? '');
        const spaces = this.db.prepare(`SELECT c.id, c.name FROM conversations c JOIN conv_members a ON a.conv_id = c.id AND a.user_id = ?
          JOIN conv_members b ON b.conv_id = c.id AND b.user_id = ? WHERE c.kind = 'space' AND c.everyone = 0 AND c.archived = 0 ORDER BY c.name COLLATE NOCASE LIMIT 50`).all(me.id, other) as Array<{ id: string; name: string }>;
        let calls: Ops['people.common']['res']['calls'] = [];
        try {
          calls = (this.db.prepare(`SELECT l.conv_id, l.ended_at, l.duration_ms, l.missed, l.video FROM call_log l
            JOIN conv_members a ON a.conv_id = l.conv_id AND a.user_id = ? JOIN conv_members b ON b.conv_id = l.conv_id AND b.user_id = ?
            JOIN conversations c ON c.id = l.conv_id WHERE c.kind = 'direct' ORDER BY l.ended_at DESC LIMIT 20`).all(me.id, other) as Array<{ conv_id: string; ended_at: number; duration_ms: number; missed: number; video: number }>)
            .map((r) => ({ at: r.ended_at, durationMs: r.duration_ms, missed: !!r.missed, video: !!r.video, convId: r.conv_id }));
        } catch { /* hubs without the call log yet */ }
        return { spaces, calls } satisfies Ops['people.common']['res'];
      }

      case 'people.spaces': {
        if (me.role === 'guest') return { spaces: [] } satisfies Ops['people.spaces']['res'];
        const convs = this.db.prepare(`SELECT c.id, c.name, EXISTS (SELECT 1 FROM conv_members x WHERE x.conv_id = c.id AND x.user_id = ?) AS mine
          FROM conversations c WHERE c.kind = 'space' AND c.everyone = 0 AND c.archived = 0 AND c.deleted_at IS NULL
          AND (c.private = 0 OR EXISTS (SELECT 1 FROM conv_members x WHERE x.conv_id = c.id AND x.user_id = ?))
          ORDER BY c.name COLLATE NOCASE LIMIT 400`).all(me.id, me.id) as Array<{ id: string; name: string | null; mine: number }>;
        if (!convs.length) return { spaces: [] } satisfies Ops['people.spaces']['res'];
        // members who are colleagues: no guests, no integrations
        const rows = this.db.prepare(`SELECT m.conv_id, m.user_id FROM conv_members m JOIN users u ON u.id = m.user_id
          WHERE u.role NOT IN ('guest', 'bot') AND m.conv_id IN (${convs.map(() => '?').join(',')})`).all(...convs.map((c) => c.id)) as Array<{ conv_id: string; user_id: string }>;
        const members = new Map<string, string[]>();
        for (const r of rows) (members.get(r.conv_id) ?? members.set(r.conv_id, []).get(r.conv_id)!).push(r.user_id);
        return {
          spaces: convs.map((c) => ({ id: c.id, name: c.name ?? '', memberIds: (members.get(c.id) ?? []).slice(0, 1000), mine: !!c.mine })).filter((c) => c.memberIds.length > 1),
        } satisfies Ops['people.spaces']['res'];
      }

      case 'msg.at': {
        const c = this.requireMember(String(d.convId), me.id);
        const at = typeof d.at === 'number' && Number.isFinite(d.at) ? d.at : Date.now();
        const r = this.db.prepare('SELECT id FROM messages WHERE conv_id = ? AND parent_id IS NULL AND deleted = 0 AND created_at >= ? ORDER BY created_at, id LIMIT 1').get(c.id, at) as { id: string } | undefined
          ?? this.db.prepare('SELECT id FROM messages WHERE conv_id = ? AND parent_id IS NULL AND deleted = 0 ORDER BY id DESC LIMIT 1').get(c.id) as { id: string } | undefined;
        return { messageId: r?.id ?? null } satisfies Ops['msg.at']['res'];
      }

      case 'msg.send': {
        const c = this.requireMember(String(d.convId), me.id);
        const fileIds = Array.isArray(d.files) ? [...new Set(d.files.filter((f): f is string => typeof f === 'string'))].slice(0, 21) : [];
        const reply = this.sendAs(me, c, cleanBody(d.body), d.parentId, fileIds, d.clientId, {});
        // "also send to the conversation": a copy in the main timeline that points back to the side-track
        if (d.alsoToConv === true && reply.parentId && !this.db.prepare('SELECT 1 FROM messages WHERE reply_to = ? AND author_id = ? AND client_id = ?').get(reply.parentId, me.id, `${d.clientId}:conv`)) {
          const copy = this.sendAs(me, c, cleanBody(d.body), null, fileIds, typeof d.clientId === 'string' ? `${d.clientId}:conv` : undefined, { skipFileCheck: true });
          this.db.prepare('UPDATE messages SET reply_to = ? WHERE id = ?').run(reply.parentId, copy.id);
          const row = this.message(copy.id);
          if (row) this.pushMessage('msg.updated', row);
        }
        return reply;
      }

      case 'msg.forward': {
        const src = this.visibleMessage(d.messageId, me.id);
        const targets = Array.isArray(d.convIds) ? [...new Set(d.convIds.filter((x): x is string => typeof x === 'string'))] : [];
        if (!targets.length) throw new MsgError('Choose where to forward it.');
        if (targets.length > 25) throw new MsgError('Forward to up to 25 conversations at a time.');
        const convs = targets.map((id) => this.requireMember(id, me.id));
        const bodies = d.bodies && typeof d.bodies === 'object' ? d.bodies as Record<string, unknown> : {};
        // a sealed message cannot be copied as it is: the app must re-seal it (or give the text) for each target
        if (isSealed(src.body) && targets.some((t) => typeof bodies[t] !== 'string')) throw new MsgError('This encrypted message can only be forwarded from the app.');
        const note = cleanBody(d.note);
        const files = this.files.forMessage(src.id).map((f) => f.id);
        const forwarded = JSON.stringify({ authorId: src.forwarded ? (parseForward(src.forwarded)?.authorId ?? src.author_id) : src.author_id, convId: src.conv_id, messageId: src.id, createdAt: src.created_at });
        const stamp = `${Date.now().toString(36)}-${src.id}`;
        const out: Message[] = [];
        for (const c of convs) {
          if (note) this.sendAs(me, c, note, undefined, [], `fwdnote-${stamp}-${c.id}`, {});
          const poll = this.db.prepare('SELECT 1 FROM polls WHERE message_id = ?').get(src.id);
          const text = typeof bodies[c.id] === 'string' ? cleanBody(bodies[c.id]) : poll ? `📊 ${src.body}` : src.body;
          out.push(this.sendAs(me, c, text, undefined, files, `fwd-${stamp}-${c.id}`, { forwarded, skipFileCheck: true, ...(src.ref ? { ref: src.ref } : {}) }));
        }
        return out satisfies Ops['msg.forward']['res'];
      }

      case 'poll.create': {
        const c = this.requireMember(String(d.convId), me.id);
        const question = str(d.question, 300);
        if (!question) throw new MsgError('Ask a question.');
        const options = Array.isArray(d.options) ? d.options.map((o) => str(o, 120)).filter(Boolean) : [];
        if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) throw new MsgError('Each choice must be different.');
        if (options.length < 2) throw new MsgError('A poll needs at least two choices.');
        if (options.length > 10) throw new MsgError('A poll can have up to 10 choices.');
        const closesAt = typeof d.closesAt === 'number' && Number.isFinite(d.closesAt) ? Math.floor(d.closesAt) : null;
        if (closesAt !== null && closesAt <= Date.now()) throw new MsgError('The closing time has already passed.');
        return this.sendAs(me, c, question, d.parentId, [], d.clientId, { poll: { options, multi: d.multi === true, anonymous: d.anonymous === true, closesAt } });
      }

      case 'poll.vote': {
        const msg = this.visibleMessage(d.messageId, me.id);
        const poll = this.pollView(msg.id, me.id);
        if (!poll) throw new MsgError('That message is not a poll.');
        if (poll.closed) throw new MsgError('This poll has closed.');
        const picks = Array.isArray(d.options) ? [...new Set(d.options.filter((o): o is number => Number.isInteger(o) && o >= 0 && o < poll.options.length))] : [];
        if (!poll.multi && picks.length > 1) throw new MsgError('Choose one option.');
        this.db.prepare('DELETE FROM poll_votes WHERE message_id = ? AND user_id = ?').run(msg.id, me.id);
        const ins = this.db.prepare('INSERT INTO poll_votes (message_id, user_id, option) VALUES (?, ?, ?)');
        for (const o of picks) ins.run(msg.id, me.id, o);
        this.pushMessage('msg.updated', msg);
        for (const o of picks) if (!poll.mine.includes(o)) this.observe?.({ kind: 'response.confirmed', messageId: msg.id, convId: msg.conv_id, userId: me.id, source: 'poll', choice: poll.options[o].text });
        return this.messageView(msg, me.id);
      }

      case 'poll.close': {
        const msg = this.visibleMessage(d.messageId, me.id);
        if (!this.db.prepare('SELECT 1 FROM polls WHERE message_id = ?').get(msg.id)) throw new MsgError('That message is not a poll.');
        if (msg.author_id !== me.id && !isAdmin) throw new MsgError('Only the person who asked can close this poll.');
        this.db.prepare('UPDATE polls SET closed = 1 WHERE message_id = ?').run(msg.id);
        this.pushMessage('msg.updated', msg);
        return this.messageView(msg, me.id);
      }

      case 'form.create': {
        const c = this.requireMember(String(d.convId), me.id);
        if (me.role === 'guest') throw new MsgError('Guests cannot create forms.');
        const title = str(d.title, 140);
        if (!title) throw new MsgError('Give the form a title.');
        const raw = Array.isArray(d.fields) ? d.fields as Array<Record<string, unknown>> : [];
        if (!raw.length) throw new MsgError('Add at least one question.');
        if (raw.length > 30) throw new MsgError('A form can have up to 30 questions.');
        const types = ['text', 'long', 'choice', 'multi', 'number', 'date', 'file', 'scan'];
        const fields: FormField[] = raw.map((f, i) => {
          const label = str(f.label, 200);
          if (!label) throw new MsgError(`Question ${i + 1} needs a label.`);
          const type = types.includes(String(f.type)) ? f.type as FormField['type'] : 'text';
          const options = type === 'choice' || type === 'multi' ? (Array.isArray(f.options) ? f.options.map((o) => str(o, 120)).filter(Boolean) : []) : undefined;
          if (options && options.length < 2) throw new MsgError(`"${label}" needs at least two choices.`);
          return { id: `q${i + 1}`, label, type, ...(options ? { options: options.slice(0, 20) } : {}), required: f.required === true };
        });
        const description = str(d.description, 1000) || null;
        const msg = this.sendAs(me, c, `📝 ${title}`, undefined, [], d.clientId, {});
        const formId = ulid();
        this.db.prepare('INSERT INTO forms (id, message_id, title, description, fields) VALUES (?, ?, ?, ?, ?)').run(formId, msg.id, title, description, JSON.stringify(fields));
        const row = this.message(msg.id)!;
        this.pushMessage('msg.updated', row);
        return this.messageView(row, me.id);
      }

      case 'form.respond': {
        const f = typeof d.formId === 'string' ? this.db.prepare('SELECT * FROM forms WHERE id = ?').get(d.formId) as { id: string; message_id: string; closed: number; fields: string } | undefined : undefined;
        const msg = f ? this.visibleMessage(f.message_id, me.id) : null;
        if (!f || !msg) throw new MsgError('Form not found.');
        if (f.closed) throw new MsgError('This form is closed.');
        const fields = JSON.parse(f.fields) as FormField[];
        const given = d.answers && typeof d.answers === 'object' ? d.answers as Record<string, unknown> : {};
        const answers: Record<string, string | string[]> = {};
        for (const q of fields) {
          const v = given[q.id];
          if (q.type === 'multi') {
            const picks = Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && (q.options ?? []).includes(x)))] : [];
            if (picks.length) answers[q.id] = picks;
          } else if (q.type === 'file') {
            if (typeof v === 'string' && v) {
              const info = this.files.info(v);
              if (!info || info.uploaderId !== me.id) throw new MsgError(`Attach the file for "${q.label}" again.`);
              this.db.prepare('INSERT OR IGNORE INTO form_files (form_id, file_id) VALUES (?, ?)').run(f.id, v);
              answers[q.id] = v;
            }
          } else {
            let t = typeof v === 'string' ? v.trim().slice(0, q.type === 'long' ? 4000 : 500) : '';
            if (t && q.type === 'choice' && !(q.options ?? []).includes(t)) throw new MsgError(`Choose one of the options for "${q.label}".`);
            if (t && q.type === 'number' && !/^-?\d+(\.\d+)?$/.test(t)) throw new MsgError(`"${q.label}" needs a number.`);
            if (t && q.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(t)) throw new MsgError(`"${q.label}" needs a date.`);
            if (q.type === 'number' && t) t = String(Number(t));
            if (t) answers[q.id] = t;
          }
          if (q.required && answers[q.id] === undefined) throw new MsgError(`"${q.label}" is required.`);
        }
        this.db.prepare('INSERT INTO form_responses (form_id, user_id, answers, at) VALUES (?, ?, ?, ?) ON CONFLICT(form_id, user_id) DO UPDATE SET answers = excluded.answers, at = excluded.at')
          .run(f.id, me.id, JSON.stringify(answers), Date.now());
        this.pushMessage('msg.updated', msg);
        const picked = fields.find((q) => (q.type === 'choice' || q.type === 'multi') && answers[q.id] !== undefined);
        this.observe?.({ kind: 'response.confirmed', messageId: msg.id, convId: msg.conv_id, userId: me.id, source: 'form', choice: picked ? [answers[picked.id]].flat().join(', ') : '', answers });
        return this.messageView(msg, me.id);
      }

      case 'form.responses':
      case 'form.close': {
        const f = typeof d.formId === 'string' ? this.db.prepare('SELECT * FROM forms WHERE id = ?').get(d.formId) as { id: string; message_id: string } | undefined : undefined;
        const msg = f ? this.visibleMessage(f.message_id, me.id) : null;
        if (!f || !msg) throw new MsgError('Form not found.');
        if (msg.author_id !== me.id && !isAdmin) throw new MsgError('Only the person who created the form can see the answers.');
        if (op === 'form.close') {
          this.db.prepare('UPDATE forms SET closed = 1 WHERE id = ?').run(f.id);
          this.pushMessage('msg.updated', msg);
          return this.messageView(msg, me.id);
        }
        const responses = (this.db.prepare('SELECT user_id, answers, at FROM form_responses WHERE form_id = ? ORDER BY at').all(f.id) as Array<{ user_id: string; answers: string; at: number }>)
          .map((r) => { let answers: Record<string, string | string[]> = {}; try { answers = JSON.parse(r.answers); } catch { /* skip */ } return { userId: r.user_id, answers, at: r.at }; });
        return { form: this.formView(msg.id, me.id)!, responses } satisfies Ops['form.responses']['res'];
      }

      case 'conv.markUnread': {
        const c = this.requireMember(String(d.convId), me.id);
        const msg = typeof d.messageId === 'string' ? this.message(d.messageId) : undefined;
        if (!msg || msg.conv_id !== c.id || msg.parent_id) throw new MsgError('Message not found.');
        // read up to the message before it, side-track replies included (those before it stay read)
        const prev = this.db.prepare('SELECT id FROM messages INDEXED BY idx_messages_conv_id WHERE conv_id = ? AND id < ? ORDER BY id DESC LIMIT 1').get(c.id, msg.id) as { id: string } | undefined;
        this.db.prepare('UPDATE conv_members SET last_read_id = ? WHERE conv_id = ? AND user_id = ?').run(prev?.id ?? null, c.id, me.id);
        this.pushConv(c.id, [me.id]);
        return this.view(c, me.id);
      }

      case 'msg.edit': {
        const msg = typeof d.messageId === 'string' ? this.message(d.messageId) : undefined;
        if (!msg || msg.deleted) throw new MsgError('Message not found.');
        this.requireMember(msg.conv_id, me.id);
        if (msg.author_id !== me.id) throw new MsgError('You can only edit your own messages.');
        const apart = me.role === 'guest' ? this.guestsApart(msg.conv_id, me.id) : null;
        if (apart) throw new MsgError(apart);
        if (msg.ref) throw new MsgError('A reference cannot be edited. Delete it and share it again.');
        this.checkWindow(msg, 'edited');
        const raw = typeof d.body === 'string' ? d.body.replace(/\r\n/g, '\n').trim() : '';
        if (!raw) throw new MsgError('A message cannot be empty. Delete it instead.');
        if (raw.length > (isSealed(raw) ? MAX_SEALED : MAX_BODY)) throw new MsgError(`Messages can be up to ${MAX_BODY} characters.`);
        // an edit must keep the keys of the message's encrypted files
        if (this.files.forMessage(msg.id).some((f) => f.sealed) && !sealsFiles(raw)) throw new MsgError('This message has encrypted files. Edit it in an app that can encrypt them, or delete it and send it again.');
        const body = this.guardText(raw, msg.conv_id);
        const conv = this.db.prepare('SELECT * FROM conversations WHERE id = ?').get(msg.conv_id) as unknown as ConvRow;
        // an edit cannot add an @everyone the author may not send (one that was there already may stay)
        if (!msg.body.includes('<@all>')) this.checkEveryone(conv, me, body);
        const plain = msg.system || msg.ref || this.db.prepare('SELECT 1 FROM polls WHERE message_id = ?').get(msg.id) ? null : this.plainReason(me, conv, body, false);
        this.beforeChange?.(msg, 'edit', me.id);
        this.db.prepare('UPDATE messages SET body = ?, edited_at = ?, plain = ? WHERE id = ?').run(body, Date.now(), plain ? JSON.stringify(plain) : null, msg.id);
        this.db.prepare('DELETE FROM mentions WHERE message_id = ?').run(msg.id);
        this.recordMentions(msg.id, msg.conv_id, body);
        this.index(msg.id, msg.conv_id, body);
        const row = this.message(msg.id)!;
        this.pushMessage('msg.updated', row);
        // (a side-track reply too: mentions in it count)
        this.pushConv(row.conv_id);
        return this.messageView(row);
      }

      case 'msg.delete': {
        const msg = typeof d.messageId === 'string' ? this.message(d.messageId) : undefined;
        if (!msg || msg.deleted) throw new MsgError('Message not found.');
        const c = this.requireMember(msg.conv_id, me.id);
        const moderating = c.kind === 'space' && this.isModerator(c, me);
        if (msg.author_id !== me.id && !moderating) throw new MsgError('You can only delete your own messages.');
        if (!moderating) this.checkWindow(msg, 'deleted');
        this.beforeChange?.(msg, 'delete', me.id);
        const why = typeof d.reason === 'string' ? d.reason.replace(/\s+/g, ' ').trim().slice(0, 200) || null : null;
        this.db.prepare('UPDATE messages SET deleted = 1, pinned = 0, edited_at = ?, removed_by = ?, removed_reason = ? WHERE id = ?').run(Date.now(), me.id, msg.author_id === me.id ? null : why, msg.id);
        this.db.prepare('DELETE FROM reactions WHERE message_id = ?').run(msg.id);
        this.db.prepare('DELETE FROM mentions WHERE message_id = ?').run(msg.id);
        this.unindex(msg.id);
        const row = this.message(msg.id)!;
        this.pushMessage('msg.updated', row);
        // a deleted side-track reply is no longer unread
        this.pushConv(row.conv_id);
        return this.messageView(row);
      }

      case 'msg.react': {
        const msg = typeof d.messageId === 'string' ? this.message(d.messageId) : undefined;
        if (!msg || msg.deleted) throw new MsgError('Message not found.');
        this.requireMember(msg.conv_id, me.id);
        const emoji = typeof d.emoji === 'string' ? d.emoji : '';
        const custom = /^:([a-z0-9][a-z0-9_-]{1,31}):$/.exec(emoji);
        if (!EMOJI_RE.test(emoji) && !(custom && this.customEmoji(custom[1]))) throw new MsgError('That reaction is not supported.');
        if (d.on === true) {
          const count = (this.db.prepare('SELECT COUNT(DISTINCT emoji) AS n FROM reactions WHERE message_id = ?').get(msg.id) as { n: number }).n;
          if (count >= 20) throw new MsgError('This message already has 20 different reactions.');
          const added = this.db.prepare('INSERT OR IGNORE INTO reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)').run(msg.id, me.id, emoji, Date.now());
          if (added.changes) this.observe?.({ kind: 'reaction.added', messageId: msg.id, convId: msg.conv_id, userId: me.id, emoji });
        } else {
          this.db.prepare('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').run(msg.id, me.id, emoji);
        }
        this.onReaction?.(msg.id, msg.conv_id, me.id, emoji, d.on === true);
        const row = this.message(msg.id)!;
        this.pushMessage('msg.updated', row);
        return this.messageView(row);
      }

      case 'msg.pin': {
        const msg = typeof d.messageId === 'string' ? this.message(d.messageId) : undefined;
        if (!msg || msg.deleted) throw new MsgError('Message not found.');
        const pc = this.requireMember(msg.conv_id, me.id);
        // a Space that keeps pins to its owner and admins: pinning and unpinning both
        if (pc.kind === 'space' && pc.pin_policy === 'moderators' && !this.isModerator(pc, me)) throw new MsgError('Only the owner and admins pin messages in this Space.');
        if (d.pinned === true) {
          const n = (this.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conv_id = ? AND pinned = 1 AND deleted = 0').get(msg.conv_id) as { n: number }).n;
          if (n >= 50) throw new MsgError('A conversation can have up to 50 pinned messages.');
        }
        let until: number | null = null;
        if (d.pinned === true && d.until !== undefined && d.until !== null) {
          if (typeof d.until !== 'number' || !Number.isFinite(d.until) || d.until < Date.now() + 60_000 || d.until > Date.now() + 366 * 86400_000) throw new MsgError('Choose how long to pin it: from a minute to a year.');
          until = Math.floor(d.until);
        }
        this.db.prepare('UPDATE messages SET pinned = ?, pin_until = ? WHERE id = ?').run(d.pinned === true ? 1 : 0, until, msg.id);
        const row = this.message(msg.id)!;
        this.pushMessage('msg.updated', row);
        return this.messageView(row);
      }

      case 'tags.top': {
        const prefix = typeof d.prefix === 'string' ? d.prefix.replace(/^#/, '').toLowerCase().slice(0, 48) : '';
        const scope = typeof d.convId === 'string' ? d.convId : null;
        const rows = this.db.prepare(`SELECT g.tag, COUNT(*) AS n FROM message_tags g JOIN conv_members cm ON cm.conv_id = g.conv_id AND cm.user_id = ?
          WHERE g.created_at > ? ${prefix ? 'AND g.tag LIKE ?' : ''} ${scope ? 'AND g.conv_id = ?' : ''} GROUP BY g.tag ORDER BY n DESC, g.tag LIMIT 20`)
          .all(me.id, Date.now() - 180 * 86400_000, ...(prefix ? [`${prefix.replace(/[%_]/g, '')}%`] : []), ...(scope ? [scope] : [])) as Array<{ tag: string; n: number }>;
        return rows.map((r) => ({ tag: r.tag, count: r.n })) satisfies Ops['tags.top']['res'];
      }

      case 'search': {
        const rawQ = typeof d.q === 'string' ? d.q.slice(0, 200) : '';
        // #tags match exactly; the other words go to the full-text index
        const tags = hashtags(rawQ);
        const q = rawQ.replace(/(^|\s)#[\p{L}][\p{L}\p{N}_-]*/gu, ' ');
        const terms = q.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_.\-]*/gu)?.slice(0, 8) ?? [];
        const from = typeof d.from === 'string' ? d.from : null;
        const kind = d.kind === 'direct' || d.kind === 'space' ? d.kind : null;
        const after = typeof d.after === 'number' && Number.isFinite(d.after) ? d.after : null;
        const before = typeof d.before === 'number' && Number.isFinite(d.before) ? d.before : null;
        const hasFile = d.hasFile === true;
        const olderThan = typeof d.olderThan === 'string' ? d.olderThan.slice(0, 40) : null;
        const scope = typeof d.convId === 'string' ? d.convId : null;
        const filtered = !!(from || kind || after !== null || before !== null || hasFile || scope || tags.length);
        // with no words, filters alone can list messages ("everything Priya sent last week")
        if (!terms.length && !(filtered && (from || hasFile || scope || after !== null || tags.length))) return { messages: [], files: [] } satisfies Ops['search']['res'];
        const limit = typeof d.limit === 'number' ? Math.max(1, Math.min(50, Math.floor(d.limit))) : 20;
        const where: string[] = ['m.deleted = 0', 'm.system IS NULL'];
        const args: Array<string | number> = [me.id];
        if (terms.length) { where.push('messages_fts MATCH ?'); args.push(terms.map((t) => `"${t.replace(/"/g, '')}"*`).join(' ')); }
        if (scope) { where.push('m.conv_id = ?'); args.push(scope); }
        for (const t of tags) { where.push('EXISTS (SELECT 1 FROM message_tags g WHERE g.message_id = m.id AND g.tag = ?)'); args.push(t); }
        if (from) { where.push('m.author_id = ?'); args.push(from); }
        if (kind) { where.push('c.kind = ?'); args.push(kind); }
        if (after !== null) { where.push('m.created_at >= ?'); args.push(after); }
        if (before !== null) { where.push('m.created_at < ?'); args.push(before); }
        if (hasFile) where.push('EXISTS (SELECT 1 FROM message_files x WHERE x.message_id = m.id)');
        if (olderThan) { where.push('m.id < ?'); args.push(olderThan); }
        // newest first without sorting every match: words read the index in its rowid order (the
        // order messages were sent, see alignSearchIndex), filters walk the messages by id; either
        // stops after a page, and only that page gets snippets
        const rows = this.db.prepare(`SELECT m.id AS message_id, ${terms.length ? "snippet(messages_fts, 0, '[[', ']]', '…', 12)" : "''"} AS snip
          FROM ${terms.length ? 'messages_fts f JOIN messages m ON m.id = f.message_id' : 'messages m'}
          CROSS JOIN conv_members cm ON cm.conv_id = m.conv_id AND cm.user_id = ?
          CROSS JOIN conversations c ON c.id = m.conv_id
          WHERE ${where.join(' AND ')} ORDER BY ${terms.length ? 'f.rowid' : 'm.id'} DESC LIMIT ?`)
          .all(...args, limit) as Array<{ message_id: string; snip: string }>;
        const messages = rows.map((r) => ({ message: this.messageView(this.message(r.message_id)!, me.id), snippet: r.snip })).filter((x) => !x.message.deleted);
        const fWhere: string[] = ['m.deleted = 0'];
        const fArgs: Array<string | number> = [me.id];
        if (terms.length) {
          // the name, or the text read from an image
          fWhere.push(`(lower(f.name) LIKE ? OR (${terms.map(() => "lower(COALESCE(f.ocr_text, '')) LIKE ?").join(' AND ')}))`);
          fArgs.push(`%${terms.join('%')}%`, ...terms.map((t) => `%${t}%`));
        }
        if (scope) { fWhere.push('mf.conv_id = ?'); fArgs.push(scope); }
        if (from) { fWhere.push('m.author_id = ?'); fArgs.push(from); }
        if (kind) { fWhere.push('c.kind = ?'); fArgs.push(kind); }
        if (after !== null) { fWhere.push('m.created_at >= ?'); fArgs.push(after); }
        if (before !== null) { fWhere.push('m.created_at < ?'); fArgs.push(before); }
        if (olderThan) { fWhere.push('mf.message_id < ?'); fArgs.push(olderThan); }
        const files = this.db.prepare(`SELECT f.*, mf.message_id, mf.conv_id FROM files f JOIN message_files mf ON mf.file_id = f.id
          JOIN conv_members cm ON cm.conv_id = mf.conv_id AND cm.user_id = ? JOIN messages m ON m.id = mf.message_id
          JOIN conversations c ON c.id = mf.conv_id
          WHERE ${fWhere.join(' AND ')} ORDER BY mf.message_id DESC LIMIT ?`)
          .all(...fArgs, terms.length ? 20 : limit) as Array<{ id: string; name: string; mime: string; size: number; uploader_id: string; created_at: number; message_id: string; conv_id: string; ocr_text: string | null }>;
        /** A few words around the first match in an image's text. */
        const textMatch = (t: string | null): string | undefined => {
          if (!t || !terms.length) return undefined;
          const at = t.toLowerCase().indexOf(terms[0]);
          if (at < 0) return undefined;
          const from = Math.max(0, at - 40);
          return `${from ? '…' : ''}${t.slice(from, at)}[[${t.slice(at, at + terms[0].length)}]]${t.slice(at + terms[0].length, at + terms[0].length + 60)}…`;
        };
        return {
          messages,
          files: files.map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, uploaderId: f.uploader_id, createdAt: f.created_at, messageId: f.message_id, convId: f.conv_id, textMatch: textMatch(f.ocr_text) })),
        } satisfies Ops['search']['res'];
      }

      case 'typing': {
        const c = this.requireMember(String(d.convId), me.id);
        const parentId = typeof d.parentId === 'string' ? d.parentId : null;
        this.deliver(this.members(c.id).filter((u) => u !== me.id), 'typing', () => ({ convId: c.id, userId: me.id, parentId }));
        return { ok: true };
      }
    }
    return undefined;
  }

  /** A Space that keeps @everyone to its owner and admins refuses it from anyone else (integrations post as before). */
  private checkEveryone(c: ConvRow, me: PublicUser, body: string): void {
    if (c.kind !== 'space' || c.mention_policy !== 'moderators' || me.role === 'bot' || !body.includes('<@all>') || isSealed(body)) return;
    if (!this.isModerator(c, me)) throw new MsgError('Only the owner and admins can @everyone in this Space. Mention the people you need by name.');
  }

  /** Post a message as someone (the person, a scheduled send, a bot or a forward). */
  sendAs(me: PublicUser, c: ConvRow, body: string, rawParent: unknown, fileIds: string[], rawClientId: unknown,
    extra: { forwarded?: string; ref?: string; skipFileCheck?: boolean; poll?: { options: string[]; multi: boolean; anonymous: boolean; closesAt: number | null } }): Message {
    if (fileIds.length > 20) throw new MsgError('Attach up to 20 files at a time.');
    if (!extra.skipFileCheck) for (const f of fileIds) if (!this.files.info(f) || !this.files.canRead(me.id, f)) throw new MsgError('One of the files is no longer available.');
    if (!body && !fileIds.length) throw new MsgError('Write something first.');
    if (body.length > (isSealed(body) ? MAX_SEALED : MAX_BODY)) throw new MsgError(`Messages can be up to ${MAX_BODY} characters.`);
    // ciphertext is useless without its key, which only an encrypted Direct message carries
    if (fileIds.some((f) => this.files.isSealed(f)) && (c.kind !== 'direct' || !sealsFiles(body))) throw new MsgError(SEALED_FILES_ONLY);
    body = this.guardText(body, c.id);
    const plain = extra.poll || extra.ref ? null : this.plainReason(me, c, body, fileIds.length > 0);
    if (c.everyone && me.role === 'guest') throw new MsgError('Guests cannot post in the Office space.');
    const apart = me.role === 'guest' ? this.guestsApart(c.id, me.id) : null;
    if (apart) throw new MsgError(apart);
    if (c.deleted_at) throw new MsgError('This Space was deleted.');
    if (c.archived) throw new MsgError('This Space is archived. Restore it to post again.');
    // announcement Spaces: only moderators start new messages (everyone can still reply in side-tracks)
    if (c.post_policy === 'moderators' && typeof rawParent !== 'string' && me.role !== 'bot' && !this.isModerator(c, me)) throw new MsgError('Only moderators post in this Space. You can reply in a side-track.');
    this.checkEveryone(c, me, body);
    const clientId = typeof rawClientId === 'string' ? rawClientId.slice(0, 96) : null;
    if (clientId) {
      const dup = this.db.prepare('SELECT * FROM messages WHERE author_id = ? AND client_id = ?').get(me.id, clientId) as MsgRow | undefined;
      if (dup) return this.messageView(dup, me.id); // a retry after a dropped connection
    }
    let parentId: string | null = null;
    if (typeof rawParent === 'string') {
      const parent = this.message(rawParent);
      if (!parent || parent.conv_id !== c.id || parent.parent_id) throw new MsgError('That message cannot be replied to.');
      parentId = parent.id;
    }
    const id = ulid();
    this.db.prepare('INSERT INTO messages (id, conv_id, author_id, body, parent_id, created_at, client_id, forwarded, ref, plain) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, c.id, me.id, body, parentId, Date.now(), clientId, extra.forwarded ?? null, extra.ref ?? null, plain ? JSON.stringify(plain) : null);
    if (extra.poll) {
      this.db.prepare('INSERT INTO polls (message_id, question, options, multi, anonymous, closes_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, body, JSON.stringify(extra.poll.options), extra.poll.multi ? 1 : 0, extra.poll.anonymous ? 1 : 0, extra.poll.closesAt);
    }
    this.recordMentions(id, c.id, body);
    this.index(id, c.id, extra.poll ? `${body} ${extra.poll.options.join(' ')}` : body);
    if (fileIds.length) this.files.link(id, c.id, fileIds);
    // sending implies you have read up to here
    if (!parentId) this.db.prepare('UPDATE conv_members SET last_read_id = ? WHERE conv_id = ? AND user_id = ?').run(id, c.id, me.id);
    const row = this.message(id)!;
    this.pushMessage('msg.new', row);
    // a side-track reply is unread for the others too
    this.pushConv(c.id);
    if (!extra.forwarded) this.outOfOffice(c, me.id, (this.db.prepare('SELECT user_id FROM mentions WHERE message_id = ?').all(id) as Array<{ user_id: string }>).map((r) => r.user_id));
    if (this.afterSend) this.afterSend(this.messageView(row), me);
    this.observe?.({ kind: 'message.new', messageId: id, convId: c.id, authorId: me.id });
    const view = this.messageView(row, me.id);
    this.onPosted?.(me, c.id, view);
    return view;
  }

  /**
   * Save a line said in a meeting's chat into its thread (meet-threads.ts), as it is said. The author
   * is a colleague or a browser guest (who has no account and is not a member). Office data-loss
   * rules apply (throws when blocked). In a Direct thread the line is stored plain and marked as
   * meeting chat: a browser guest holds no keys, so these lines were never end-to-end encrypted.
   */
  postMeetLine(author: PublicUser, convId: string, body: string, fileIds: string[], at = Date.now()): MsgRow {
    const c = this.conv(convId);
    if (!c) throw new MsgError('Conversation not found.');
    const text = this.guardText(cleanBody(body).slice(0, MAX_BODY), c.id);
    if (!text && !fileIds.length) throw new MsgError('Write something first.');
    const id = ulid(at);
    const plain = c.kind === 'direct' ? JSON.stringify({ reason: 'meeting', users: [] }) : null;
    this.db.prepare('INSERT INTO messages (id, conv_id, author_id, body, parent_id, created_at, client_id, plain) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)')
      .run(id, c.id, author.id, text, at, `meet-${id}`, plain);
    this.recordMentions(id, c.id, text);
    this.index(id, c.id, text);
    if (fileIds.length) this.files.link(id, c.id, fileIds.slice(0, 20));
    if (this.isMember(c.id, author.id)) this.db.prepare('UPDATE conv_members SET last_read_id = ? WHERE conv_id = ? AND user_id = ?').run(id, c.id, author.id);
    const row = this.message(id)!;
    this.pushMessage('msg.new', row);
    this.pushConv(c.id);
    this.observe?.({ kind: 'message.new', messageId: id, convId: c.id, authorId: author.id });
    return row;
  }

  /** The files on a message (meeting recaps). */
  filesOf(messageId: string): FileInfo[] { return this.files.forMessage(messageId); }

  /** Conversation kind and archived state (meeting threads). */
  convKind(convId: string): 'space' | 'direct' | null {
    return this.conv(convId)?.kind ?? null;
  }

  /** Add wrapped keys to sealed messages the caller can read (history for their new devices). */
  addKeys(me: PublicUser, items: unknown, deviceOwner: (deviceId: string) => string | null): number {
    const list = Array.isArray(items) ? items.slice(0, 500) as Array<{ messageId?: unknown; wraps?: unknown }> : [];
    let n = 0;
    for (const it of list) {
      const msg = typeof it.messageId === 'string' ? this.message(it.messageId) : undefined;
      if (!msg || msg.deleted || !isSealed(msg.body) || !this.isMember(msg.conv_id, me.id) || !it.wraps || typeof it.wraps !== 'object') continue;
      const members = new Set(this.members(msg.conv_id));
      // only for devices of people in the conversation
      const wraps = Object.fromEntries(Object.entries(it.wraps as Record<string, unknown>).filter(([dev, w]) => typeof w === 'string' && members.has(deviceOwner(dev) ?? '')).map(([dev, w]) => [dev, w as string]));
      if (!Object.keys(wraps).length) continue;
      const next = addWraps(msg.body, wraps);
      if (next && next !== msg.body) { this.db.prepare('UPDATE messages SET body = ? WHERE id = ?').run(next, msg.id); n++; }
    }
    return n;
  }

  /** Remove a message and its side-track for good (retention). Returns how many messages went. */
  purge(messageId: string): number {
    const msg = this.message(messageId);
    if (!msg) return 0;
    const ids = [msg.id, ...(this.db.prepare('SELECT id FROM messages WHERE parent_id = ?').all(msg.id) as Array<{ id: string }>).map((r) => r.id)];
    for (const id of ids) {
      for (const t of ['reactions', 'mentions', 'polls', 'poll_votes', 'message_files', 'stars']) this.db.prepare(`DELETE FROM ${t} WHERE message_id = ?`).run(id);
      const form = this.db.prepare('SELECT id FROM forms WHERE message_id = ?').get(id) as { id: string } | undefined;
      if (form) { this.db.prepare('DELETE FROM form_responses WHERE form_id = ?').run(form.id); this.db.prepare('DELETE FROM forms WHERE id = ?').run(form.id); }
      this.unindex(id);
      this.db.prepare('DELETE FROM search_rows WHERE message_id = ?').run(id);
      for (const forget of this.purgeExtras) forget(id);
      this.db.prepare('DELETE FROM messages WHERE id = ?').run(id);
    }
    this.deliver(this.members(msg.conv_id), 'msg.removed', () => ({ convId: msg.conv_id, messageIds: ids }));
    this.pushConv(msg.conv_id);
    return ids.length;
  }

  /** A guest comes into a Space through an invite: they are added, and the Space is told who invited them. */
  admitGuest(convId: string, guestId: string, inviterId: string): void {
    const c = this.conv(convId);
    if (!c || c.kind !== 'space' || c.everyone || c.deleted_at || this.isMember(convId, guestId)) return;
    this.addMember(convId, guestId);
    this.pushConv(convId);
    this.notice(convId, inviterId, 'added', [guestId]);
  }

  /** The one-to-one Direct conversation of two people, made when there is none yet. */
  ensureDirect(a: string, b: string): string {
    const key = [a, b].sort().join(',');
    const existing = this.db.prepare('SELECT id FROM conversations WHERE direct_key = ?').get(key) as { id: string } | undefined;
    if (existing) return existing.id;
    const id = ulid();
    this.db.prepare(`INSERT INTO conversations (id, kind, private, direct_key, created_by, created_at) VALUES (?, 'direct', 1, ?, ?, ?)`).run(id, key, b, Date.now());
    for (const u of [a, b]) this.addMember(id, u);
    this.pushConv(id);
    return id;
  }

  // ------------------------------------------------------------ for groups.ts (templates, links, join requests)
  /** A conversation's row, deleted ones included. */
  convRow(convId: string): ConvRow | undefined { return this.conv(convId); }
  /** The Space's owner, one of its admins, or an administrator of the office (no membership asked). */
  moderatesRow(c: ConvRow, user: PublicUser): boolean { return this.isModerator(c, user); }
  /** The Space's owner, or an administrator (on its row). */
  ownsRow(c: ConvRow, user: PublicUser): boolean { return this.owns(c, user); }
  /** A conversation as one person sees it. */
  viewOf(convId: string, viewer: string): Conversation | null { const c = this.conv(convId); return c ? this.view(c, viewer) : null; }
  /** A notice in a conversation, from groups.ts. */
  postNotice(convId: string, actorId: string, kind: NonNullable<Message['system']>['kind'], users: string[], why?: NonNullable<Message['system']>['why']): void {
    this.notice(convId, actorId, kind, users, undefined, undefined, why);
  }
  /** Set a new group's rules (a template or a copy): only words the hub knows are written. */
  setRules(convId: string, r: Partial<Record<(typeof POLICY_FIELDS)[number], string>> & { findable?: boolean }): void {
    for (const field of POLICY_FIELDS) {
      const v = r[field];
      if (v === 'everyone' || v === 'moderators') this.db.prepare(`UPDATE conversations SET ${POLICY_COLUMN[field]} = ? WHERE id = ?`).run(v, convId);
    }
    if (typeof r.findable === 'boolean') this.db.prepare('UPDATE conversations SET findable = ? WHERE id = ?').run(r.findable ? 1 : 0, convId);
    this.pushConv(convId);
  }
  /** A note pinned for everyone in a new group, posted by whoever made it (a template's or a copied pin). */
  pinNote(me: PublicUser, convId: string, text: string, clientId: string): void {
    const c = this.requireMember(convId, me.id);
    const m = this.sendAs(me, c, cleanBody(text).slice(0, MAX_BODY), undefined, [], clientId, {});
    this.db.prepare('UPDATE messages SET pinned = 1, pin_until = NULL WHERE id = ?').run(m.id);
    const row = this.message(m.id);
    if (row) this.pushMessage('msg.updated', row);
  }
  /** Archive or restore from the Control room (an administrator who may not be in it). */
  setArchived(convId: string, actorId: string, archived: boolean): void {
    const c = this.conv(convId);
    if (!c || c.kind !== 'space' || c.everyone || c.deleted_at) throw new MsgError('Group not found.');
    if (!!c.archived === archived) return;
    this.db.prepare('UPDATE conversations SET archived = ? WHERE id = ?').run(archived ? 1 : 0, c.id);
    this.pushConv(c.id);
    this.notice(c.id, actorId, archived ? 'archived' : 'restored', []);
  }

  /** The Space's owner, or an administrator. */
  ownsConv(convId: string, user: PublicUser): boolean {
    const c = this.conv(convId);
    return !!c && this.owns(c, user);
  }

  /** The conversation row for a member (throws otherwise). */
  memberConv(convId: string, userId: string): ConvRow {
    return this.requireMember(convId, userId);
  }

  /** The Space's creator, one of its moderators, or an administrator. */
  moderates(convId: string, user: PublicUser): boolean {
    return this.isModerator(this.requireMember(convId, user.id), user);
  }

  private recordMentions(messageId: string, convId: string, body: string): void {
    const members = new Set(this.members(convId));
    const ids = new Set<string>();
    for (const m of body.matchAll(MENTION_RE)) {
      if (m[1] === 'all') for (const u of members) ids.add(u);
      else if (members.has(m[1])) ids.add(m[1]);
    }
    const ins = this.db.prepare('INSERT OR IGNORE INTO mentions (message_id, conv_id, user_id) VALUES (?, ?, ?)');
    for (const u of ids) ins.run(messageId, convId, u);
  }
}
