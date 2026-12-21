// Waiting on (docs/WAITING.md): messages their authors marked as waiting for an answer. The asker
// sees what they wait on; each person asked sees what was asked of them; nobody else sees either,
// and nothing here goes into reports or exports. For encrypted Direct messages only ids and people
// are kept, never text. An item clears itself when someone asked answers (a reply in the Direct,
// a side-track reply, a reply quoting it, or a ✔ reaction).
import type { DatabaseSync } from 'node:sqlite';
import { isSealed } from '@dex/core/e2e';
import type { EventName, Message, PublicUser } from '@dex/core';
import { ANSWER_EMOJI, SUGGEST_AFTER_MINUTES, SUGGEST_PER_DAY, firstLine, workingMinutes } from '@dex/core/waiting';
import type { WaitingItem, WaitingLists, WaitingPerson } from '@dex/core/waiting';
import { MsgError } from './messaging.ts';
import type { Messaging } from './messaging.ts';
import type { Store } from './store.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS waiting (
  message_id TEXT PRIMARY KEY, conv_id TEXT NOT NULL, asker_id TEXT NOT NULL, asked TEXT NOT NULL DEFAULT '[]',
  not_mine TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, nudged_on TEXT, cleared_at INTEGER, cleared_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_waiting_asker ON waiting(asker_id, cleared_at);
CREATE INDEX IF NOT EXISTS idx_waiting_conv ON waiting(conv_id, cleared_at);
CREATE TABLE IF NOT EXISTS waiting_questions (
  message_id TEXT PRIMARY KEY, conv_id TEXT NOT NULL, asker_id TEXT NOT NULL, other_id TEXT NOT NULL,
  created_at INTEGER NOT NULL, suggested_on TEXT
);
`;

interface Row { message_id: string; conv_id: string; asker_id: string; asked: string; not_mine: string; created_at: number; nudged_on: string | null; cleared_at: number | null; cleared_by: string | null }
interface QuestionRow { message_id: string; conv_id: string; asker_id: string; other_id: string; created_at: number; suggested_on: string | null }

const ids = (s: string): string[] => { try { const v = JSON.parse(s) as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; } };

export interface WaitingDeps {
  db: DatabaseSync;
  store: Store;
  messaging: Messaging;
  deliver: (userIds: string[], name: EventName, data: (uid: string) => unknown) => void;
  now: () => number;
  today: () => string;
  /** The office's working days and hours (Nib's): ages and the suggestion count only working time. */
  workingDay: () => { start: string; end: string; isWorkday: (date: string) => boolean };
  /** On leave that day: the day they are back. */
  leaveBack: (uid: string, date: string) => string | null;
  online: (uid: string) => boolean;
  busy: (uid: string) => string | null;
  /** Nib's line offering to track a question (false when Nib could not post it). */
  suggest: (uid: string, messageId: string, body: string) => boolean;
  log: (level: 'info' | 'warn' | 'error', msg: string, extra?: Record<string, unknown>) => void;
}

export class Waiting {
  private readonly d: WaitingDeps;
  private readonly db: DatabaseSync;
  private lastTick = 0;

  constructor(d: WaitingDeps) {
    this.d = d;
    this.db = d.db;
    this.db.exec(SCHEMA);
    d.messaging.purgeExtras.push((id) => {
      this.db.prepare('DELETE FROM waiting WHERE message_id = ?').run(id);
      this.db.prepare('DELETE FROM waiting_questions WHERE message_id = ?').run(id);
    });
  }

  handle(op: string, me: PublicUser, d: Record<string, unknown>): unknown {
    if (me.role === 'bot') throw new MsgError('Waiting on is for people.');
    const messageId = typeof d.messageId === 'string' ? d.messageId : '';
    switch (op) {
      case 'waiting.list': return this.lists(me.id) satisfies WaitingLists;
      case 'waiting.mark': return this.mark(me, messageId, Array.isArray(d.askedIds) ? d.askedIds : []);
      case 'waiting.clear': {
        const r = this.open(messageId);
        if (!r || r.asker_id !== me.id) throw new MsgError('That message is not on your Waiting list.');
        this.clear(r, me.id);
        return { ok: true };
      }
      case 'waiting.notMine': {
        const r = this.open(messageId);
        if (!r || !ids(r.asked).includes(me.id)) throw new MsgError('That was not asked of you.');
        const not = new Set(ids(r.not_mine));
        not.add(me.id);
        this.db.prepare('UPDATE waiting SET not_mine = ? WHERE message_id = ?').run(JSON.stringify([...not]), r.message_id);
        this.changed(r);
        return { ok: true };
      }
      case 'waiting.nudge': {
        const r = this.open(messageId);
        if (!r || r.asker_id !== me.id) throw new MsgError('That message is not on your Waiting list.');
        const item = this.item(r);
        if (!item.canNudge) throw new MsgError(item.nudgedToday ? 'You nudged this today already. Try again on the next working day.' : 'Nobody who can answer it is in today.');
        this.db.prepare('UPDATE waiting SET nudged_on = ? WHERE message_id = ?').run(this.d.today(), r.message_id);
        this.changed(r);
        return this.item(this.open(messageId)!) satisfies WaitingItem;
      }
      case 'waiting.question': {
        const msg = this.d.messaging.row(messageId);
        if (!msg || msg.author_id !== me.id || msg.deleted || msg.parent_id) return { ok: true };
        const other = this.directOther(msg.conv_id, me.id);
        if (other && this.askable(other)) this.db.prepare('INSERT OR IGNORE INTO waiting_questions (message_id, conv_id, asker_id, other_id, created_at) VALUES (?, ?, ?, ?, ?)').run(msg.id, msg.conv_id, me.id, other, msg.created_at);
        return { ok: true };
      }
    }
    return undefined;
  }

  // ------------------------------------------------------------ marking and clearing
  private mark(me: PublicUser, messageId: string, askedIds: unknown[]): WaitingItem {
    const msg = this.d.messaging.row(messageId);
    if (!msg || msg.deleted || msg.author_id !== me.id) throw new MsgError('Only your own messages can wait for an answer.');
    const members = new Set(this.d.messaging.members(msg.conv_id));
    if (!members.has(me.id)) throw new MsgError('That message is in a conversation you are not part of.');
    const other = this.directOther(msg.conv_id, me.id);
    let asked: string[];
    if (other) asked = [other];
    // the hub reads mentions itself where it can; in an encrypted conversation the app says who it named
    else if (!isSealed(msg.body)) asked = (this.db.prepare('SELECT user_id FROM mentions WHERE message_id = ?').all(msg.id) as Array<{ user_id: string }>).map((x) => x.user_id);
    else asked = askedIds.filter((x): x is string => typeof x === 'string' && members.has(x));
    asked = [...new Set(asked)].filter((id) => id !== me.id && this.askable(id)).slice(0, 25);
    this.db.prepare(`INSERT INTO waiting (message_id, conv_id, asker_id, asked, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(message_id) DO UPDATE SET asked = excluded.asked, not_mine = '[]', created_at = excluded.created_at, nudged_on = NULL, cleared_at = NULL, cleared_by = NULL`)
      .run(msg.id, msg.conv_id, me.id, JSON.stringify(asked), this.d.now());
    this.db.prepare('DELETE FROM waiting_questions WHERE message_id = ?').run(msg.id);
    const r = this.open(msg.id)!;
    this.changed(r);
    return this.item(r);
  }

  /** Someone answered: clears it when they are one of the people asked (anyone but the asker, where nobody was named). */
  private answered(messageId: string, byId: string): void {
    const r = this.open(messageId);
    if (!r || byId === r.asker_id) return;
    const asked = ids(r.asked);
    if (asked.length && !asked.includes(byId)) return;
    this.clear(r, byId);
  }

  private clear(r: Row, byId: string): void {
    this.db.prepare('UPDATE waiting SET cleared_at = ?, cleared_by = ? WHERE message_id = ? AND cleared_at IS NULL').run(this.d.now(), byId, r.message_id);
    this.changed(r);
  }

  /** A message was posted: replies clear what they answer, and an answered question is no longer offered. */
  onPosted(author: PublicUser, convId: string, msg: Message): void {
    if (msg.parentId) this.answered(msg.parentId, author.id);
    if (msg.inReplyTo?.messageId) this.answered(msg.inReplyTo.messageId, author.id);
    const open = this.db.prepare('SELECT * FROM waiting WHERE conv_id = ? AND cleared_at IS NULL AND asker_id != ? AND created_at <= ?').all(convId, author.id, msg.createdAt) as unknown as Row[];
    // in a Direct of two, anything the other person writes after it answers it
    if (open.length && this.directOther(convId, author.id)) for (const r of open) this.answered(r.message_id, author.id);
    this.db.prepare('DELETE FROM waiting_questions WHERE conv_id = ? AND other_id = ? AND suggested_on IS NULL').run(convId, author.id);
  }

  /** A ✔ (or 👍) from someone asked answers it. */
  onReaction(messageId: string, userId: string, emoji: string, on: boolean): void {
    if (on && ANSWER_EMOJI.has(emoji)) this.answered(messageId, userId);
  }

  // ------------------------------------------------------------ lists
  lists(uid: string): WaitingLists {
    const live = 'w.cleared_at IS NULL AND EXISTS (SELECT 1 FROM messages m WHERE m.id = w.message_id AND m.deleted = 0)';
    const mine = this.db.prepare(`SELECT w.* FROM waiting w WHERE w.asker_id = ? AND ${live} ORDER BY w.created_at LIMIT 200`).all(uid) as unknown as Row[];
    const asked = (this.db.prepare(`SELECT w.* FROM waiting w, json_each(w.asked) j WHERE j.value = ? AND ${live} ORDER BY w.created_at LIMIT 200`).all(uid) as unknown as Row[])
      .filter((r) => !ids(r.not_mine).includes(uid) && this.d.messaging.isMember(r.conv_id, uid));
    return { mine: mine.map((r) => this.item(r)), asked: asked.map((r) => this.item(r)) };
  }

  private item(r: Row): WaitingItem {
    const today = this.d.today();
    const active = new Set(this.d.store.activeUsers().map((u) => u.id));
    const notMine = new Set(ids(r.not_mine));
    const asked: WaitingPerson[] = ids(r.asked).map((id) => ({ id, back: this.d.leaveBack(id, today), left: !active.has(id), notMine: notMine.has(id) }));
    const msg = this.d.messaging.row(r.message_id);
    const nudgedToday = r.nudged_on === today;
    const reachable = asked.length === 0 || asked.some((p) => !p.back && !p.left && !p.notMine);
    return {
      messageId: r.message_id, convId: r.conv_id, parentId: msg?.parent_id ?? null, askerId: r.asker_id, asked, createdAt: r.created_at,
      ageMinutes: workingMinutes(r.created_at, this.d.now(), this.d.workingDay()),
      preview: msg && !isSealed(msg.body) ? firstLine(msg.body) : null,
      nudgedToday, canNudge: !nudgedToday && reachable && this.d.workingDay().isWorkday(today),
    };
  }

  // ------------------------------------------------------------ Nib's offer for unanswered questions
  /** Once a minute: a Direct question unanswered for two working hours, offered to its asker once (two a day at most). */
  tick(at?: number): void {
    const now = at ?? this.d.now();
    if (at === undefined && now - this.lastTick < 55_000) return;
    this.lastTick = now;
    this.db.prepare('DELETE FROM waiting_questions WHERE created_at < ?').run(now - 14 * 86_400_000);
    const day = this.d.workingDay();
    const today = this.d.today();
    if (!day.isWorkday(today)) return;
    const rows = this.db.prepare('SELECT * FROM waiting_questions WHERE suggested_on IS NULL ORDER BY created_at LIMIT 500').all() as unknown as QuestionRow[];
    for (const q of rows) {
      const msg = this.d.messaging.row(q.message_id);
      const answered = !!this.db.prepare('SELECT 1 FROM messages WHERE conv_id = ? AND author_id = ? AND created_at > ? AND deleted = 0 LIMIT 1').get(q.conv_id, q.other_id, q.created_at);
      if (!msg || msg.deleted || answered || this.open(q.message_id)) { this.db.prepare('DELETE FROM waiting_questions WHERE message_id = ?').run(q.message_id); continue; }
      if (workingMinutes(q.created_at, now, day) < SUGGEST_AFTER_MINUTES) continue;
      const n = (this.db.prepare('SELECT COUNT(*) AS n FROM waiting_questions WHERE asker_id = ? AND suggested_on = ?').get(q.asker_id, today) as { n: number }).n;
      if (n >= SUGGEST_PER_DAY || !this.d.online(q.asker_id) || this.d.busy(q.asker_id)) continue;
      const name = this.d.store.userById(q.other_id)?.displayName.split(' ')[0] ?? 'them';
      if (this.d.suggest(q.asker_id, q.message_id, `Still waiting on ${name}? I can keep it under Waiting on your Desk.`)) {
        this.db.prepare('UPDATE waiting_questions SET suggested_on = ? WHERE message_id = ?').run(today, q.message_id);
      }
    }
  }

  /** Nib's card for an offer, for its asker only. */
  suggestion(me: PublicUser, messageId: string): { messageId: string; convId: string; askedId: string; tracked: boolean } | null {
    const q = this.db.prepare('SELECT * FROM waiting_questions WHERE message_id = ? AND asker_id = ?').get(messageId, me.id) as QuestionRow | undefined;
    const r = this.db.prepare('SELECT * FROM waiting WHERE message_id = ? AND asker_id = ?').get(messageId, me.id) as Row | undefined;
    if (q) return { messageId, convId: q.conv_id, askedId: q.other_id, tracked: !!r && r.cleared_at === null };
    if (r) return { messageId, convId: r.conv_id, askedId: ids(r.asked)[0] ?? '', tracked: r.cleared_at === null };
    return null;
  }

  // ------------------------------------------------------------ helpers
  private open(messageId: string): Row | undefined {
    return this.db.prepare('SELECT * FROM waiting WHERE message_id = ? AND cleared_at IS NULL').get(messageId) as Row | undefined;
  }
  /** The other person in a Direct of two people (null in a group or a Space). */
  private directOther(convId: string, uid: string): string | null {
    const c = this.db.prepare('SELECT kind FROM conversations WHERE id = ?').get(convId) as { kind: string } | undefined;
    if (c?.kind !== 'direct') return null;
    const m = this.d.messaging.members(convId);
    return m.length === 2 && m.includes(uid) ? (m.find((x) => x !== uid) ?? null) : null;
  }
  /** Members of the office can be asked; guests and bots are never asked. */
  private askable(id: string): boolean {
    const u = this.d.store.userById(id);
    return !!u && u.role !== 'guest' && u.role !== 'bot';
  }
  private changed(r: Row): void {
    this.d.deliver([...new Set([r.asker_id, ...ids(r.asked)])], 'waiting.changed', () => ({ messageId: r.message_id }));
  }
}
