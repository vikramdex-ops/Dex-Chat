// Meeting transcripts (docs/MEETINGS.md, "Transcripts and minutes"). The desktop apps turn speech
// into text on their own PCs and send the lines here; the hub keeps them with the meeting's
// occurrence, notices action points said aloud (suggestions for the note-taker), and writes the
// minutes from the transcript, the meeting chat, the agenda and the register when a recap is read.
// Lines go when the thread's messages of that age would (the office's retention), unless on hold.
import type { DatabaseSync } from 'node:sqlite';
import {
  HEARD_BATCH_MAX, SUGGEST_MIN, TRANSCRIPT_PAGE, TRANSCRIPT_TEXT_MAX, isWebGuest, spokenAction, ulid, writeMinutes,
} from '@dex/core';
import type { EventName, AiLine, HeardLine, Minutes, MeetOccurrence, NibPerson, PublicUser, SpokenSuggestion, TranscriptLine } from '@dex/core';
import { ThreadError } from './meet-threads.ts';
import type { MeetThreads } from './meet-threads.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meet_transcript (
  id TEXT PRIMARY KEY, occ_id TEXT NOT NULL, conv_id TEXT NOT NULL, room_id TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL,
  guest INTEGER NOT NULL, at INTEGER NOT NULL, end_at INTEGER NOT NULL, text TEXT NOT NULL, by_device TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_meet_transcript_occ ON meet_transcript(occ_id, at);
CREATE INDEX IF NOT EXISTS idx_meet_transcript_conv ON meet_transcript(conv_id, at);
CREATE TABLE IF NOT EXISTS meet_suggestions (
  id TEXT PRIMARY KEY, occ_id TEXT NOT NULL, line_id TEXT NOT NULL, kind TEXT NOT NULL, task TEXT NOT NULL, owner_id TEXT, owner_name TEXT, due TEXT,
  speaker_id TEXT NOT NULL, speaker_name TEXT NOT NULL, at INTEGER NOT NULL, quote TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open',
  action_id TEXT, answered_by TEXT, answered_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_meet_suggestions_occ ON meet_suggestions(occ_id, at);
`;

interface LineRow { id: string; occ_id: string; user_id: string; name: string; guest: number; at: number; end_at: number; text: string }
interface SugRow {
  id: string; occ_id: string; kind: 'action'; task: string; owner_id: string | null; owner_name: string | null; due: string | null;
  speaker_id: string; speaker_name: string; at: number; quote: string; state: SpokenSuggestion['state']; action_id: string | null;
}

/** Who spoke, as the Rooms know the device. */
export interface Speaker { userId: string; name: string }

export interface TranscriptDeps {
  db: DatabaseSync;
  threads: MeetThreads;
  /** The office allows meetings to be written down. */
  allowed(): boolean;
  /** Colleagues, to recognise names in what was said. */
  activeUsers(): PublicUser[];
  deliver(userIds: string[], name: EventName, data: unknown): void;
  /** The thread's kind (an end-to-end encrypted Direct conversation is never written down on the hub). */
  convKind(convId: string): 'direct' | 'space' | null;
  audit(actor: string | null, action: string, target: string | null, meta?: Record<string, unknown>): void;
  now?(): number;
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const localDate = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export class MeetTranscripts {
  private readonly d: TranscriptDeps;
  private readonly db: DatabaseSync;

  constructor(d: TranscriptDeps) {
    this.d = d;
    this.db = d.db;
    this.db.exec(SCHEMA);
  }

  private now(): number { return this.d.now?.() ?? Date.now(); }

  /** Is speech in a Room of this occurrence written down? Not in an encrypted Direct conversation, and only when the office allows it. */
  writes(occ: MeetOccurrence | null): boolean {
    return !!occ && this.d.allowed() && this.d.convKind(occ.convId) !== 'direct';
  }

  /**
   * Lines heard in a Room of an occurrence. `speakerOf` names the voice of a device in the Room
   * (null: not in it); a line without a device is the sender's own voice. Returns how many were kept.
   */
  heard(occId: string, roomId: string, me: PublicUser, myDevice: string, lines: unknown, speakerOf: (deviceId: string) => Speaker | null, notify: string[]): number {
    const occ = this.d.threads.occurrence(occId);
    if (!occ || occ.state !== 'live' || !this.writes(occ)) return 0;
    if (!Array.isArray(lines)) throw new ThreadError('Nothing heard.');
    const t = this.now();
    const people = this.people(occId);
    let saved = 0;
    const insert = this.db.prepare(`INSERT INTO meet_transcript (id, occ_id, conv_id, room_id, user_id, name, guest, at, end_at, text, by_device, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const raw of lines.slice(0, HEARD_BATCH_MAX) as HeardLine[]) {
      const text = clean(raw?.text, TRANSCRIPT_TEXT_MAX);
      if (!text) continue;
      const at = typeof raw.at === 'number' && Number.isFinite(raw.at) ? Math.min(t, Math.max(occ.startedAt - 60_000, raw.at)) : t;
      const endAt = typeof raw.endAt === 'number' && Number.isFinite(raw.endAt) ? Math.min(t + 5_000, Math.max(at, raw.endAt)) : at;
      const who = typeof raw.deviceId === 'string' && raw.deviceId && raw.deviceId !== myDevice ? speakerOf(raw.deviceId) : { userId: me.id, name: me.displayName };
      if (!who) continue;
      const name = this.d.threads.speakerName(occId, who.userId, who.name);
      // two people in one cabin: each PC hears the other's voice too. The same words from another
      // person at the same moment are one line, kept once: the fuller one, which the speaker's own
      // microphone (nearest the voice) writes (the idea from Hex's meeting echo removal, src/meeting/echo.rs)
      const twin = this.bleed(occId, who.userId, at, endAt, text);
      if (twin === 'drop') continue;
      if (twin) this.db.prepare('DELETE FROM meet_transcript WHERE id = ?').run(twin);
      const id = ulid();
      insert.run(id, occId, occ.convId, roomId, who.userId, name, isWebGuest(who.userId) ? 1 : 0, at, endAt, text, myDevice, t);
      saved++;
      try { this.onSaved?.(roomId, this.lineView(this.db.prepare('SELECT * FROM meet_transcript WHERE id = ?').get(id) as unknown as LineRow)); } catch { /* captions only */ }
      this.suggest(occ, { id, user_id: who.userId, name, at, text }, people, notify);
    }
    return saved;
  }

  /** Another person's line with these same words at this moment: 'drop' this one (that one is fuller), its id (this one is fuller), or null. */
  private bleed(occId: string, userId: string, at: number, endAt: number, text: string): 'drop' | string | null {
    // the same sound at the same moment (a reply that repeats someone's words comes after them)
    const near = (this.db.prepare('SELECT id, text, at, end_at FROM meet_transcript WHERE occ_id = ? AND user_id != ? AND at BETWEEN ? AND ?').all(occId, userId, at - 1500, at + 1500) as Array<{ id: string; text: string; at: number; end_at: number }>)
      .filter((n) => Math.min(n.end_at, endAt) - Math.max(n.at, at) >= 0.5 * Math.min(n.end_at - n.at, endAt - at));
    const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const mine = words(text);
    if (mine.length < 3) return null;
    for (const n of near) {
      const theirs = words(n.text);
      const a = new Set(mine), b = new Set(theirs);
      const shared = [...a].filter((w) => b.has(w)).length;
      if (shared / Math.min(a.size, b.size) < 0.7) continue;
      return theirs.length >= mine.length ? 'drop' : n.id;
    }
    return null;
  }

  /** A line was kept (live captions: hub.ts sends it to the devices that asked). */
  onSaved?: (roomId: string, line: TranscriptLine) => void;

  people(occId: string): NibPerson[] {
    const guests = this.db.prepare('SELECT DISTINCT user_id, name FROM meet_transcript WHERE occ_id = ? AND guest = 1').all(occId) as Array<{ user_id: string; name: string }>;
    return [...this.d.activeUsers().filter((u) => u.role !== 'bot').map((u) => ({ id: u.id, name: u.displayName })), ...guests.map((g) => ({ id: g.user_id, name: g.name }))];
  }

  /** An action point said aloud: a suggestion for whoever keeps the register. */
  private suggest(occ: MeetOccurrence, line: { id: string; user_id: string; name: string; at: number; text: string }, people: NibPerson[], notify: string[]): void {
    for (const sentence of line.text.split(/(?<=[.?!])\s+/)) {
      const a = spokenAction(sentence, { people, today: localDate(line.at), speaker: { id: isWebGuest(line.user_id) ? null : line.user_id, name: line.name } });
      if (!a || a.confidence < SUGGEST_MIN) continue;
      // said twice in a row ("Ravi, send the GA by Friday." "Yes, I'll send the GA by Friday."): one suggestion
      const recent = this.db.prepare(`SELECT task FROM meet_suggestions WHERE occ_id = ? AND at > ? ORDER BY at DESC LIMIT 5`).all(occ.id, line.at - 120_000) as Array<{ task: string }>;
      const words = new Set(a.task.toLowerCase().split(/\W+/).filter((w) => w.length > 3));
      // short tasks ("Get up") have no long words to compare: the same words are the same task
      if (recent.some((r) => r.task.trim().toLowerCase() === a.task.trim().toLowerCase())) continue;
      if (recent.some((r) => { const o = r.task.toLowerCase().split(/\W+/).filter((w) => w.length > 3); return o.length && o.filter((w) => words.has(w)).length / Math.max(o.length, words.size) >= 0.6; })) continue;
      const id = ulid();
      const ownerGuest = a.owner && (a.owner.id === null || isWebGuest(a.owner.id ?? ''));
      this.db.prepare(`INSERT INTO meet_suggestions (id, occ_id, line_id, kind, task, owner_id, owner_name, due, speaker_id, speaker_name, at, quote) VALUES (?, ?, ?, 'action', ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, occ.id, line.id, a.task, ownerGuest ? null : a.owner?.id ?? null, ownerGuest ? a.owner!.name : null, a.due, line.user_id, line.name, line.at, sentence.slice(0, 400));
      const s = this.sugView(this.sugRow(id)!);
      if (notify.length) this.d.deliver(notify, 'meet.suggestion', s);
    }
  }

  private sugRow(id: unknown): SugRow | undefined {
    return typeof id === 'string' ? this.db.prepare('SELECT * FROM meet_suggestions WHERE id = ?').get(id) as SugRow | undefined : undefined;
  }

  private sugView(r: SugRow): SpokenSuggestion {
    return {
      id: r.id, occurrenceId: r.occ_id, kind: r.kind, task: r.task, ownerId: r.owner_id, ownerName: r.owner_name, due: r.due,
      speakerId: r.speaker_id, speakerName: r.speaker_name, at: r.at, quote: r.quote, state: r.state, actionId: r.action_id,
    };
  }

  private lineView(r: LineRow): TranscriptLine {
    return { id: r.id, occurrenceId: r.occ_id, userId: r.user_id, name: r.name, guest: !!r.guest, at: r.at, endAt: r.end_at, text: r.text };
  }

  // ------------------------------------------------------------ reading
  page(me: PublicUser, d: Record<string, unknown>): { lines: TranscriptLine[]; next: string | null; total: number } {
    const o = this.d.threads.readable(me, d.occurrenceId);
    return this.pageOf(o.id, typeof d.after === 'string' ? d.after : '', clean(d.q, 80));
  }

  private pageOf(occId: string, after: string, q: string): { lines: TranscriptLine[]; next: string | null; total: number } {
    const like = q ? `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
    // ordered by when it was said, then by id: the cursor is "at:id"
    const [afterAt, afterId] = after.includes(':') ? [Number(after.split(':')[0]) || 0, after.split(':')[1]] : [0, ''];
    const rows = this.db.prepare(`SELECT * FROM meet_transcript WHERE occ_id = ? AND (at > ? OR (at = ? AND id > ?))
      ${like ? "AND (text LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\')" : ''} ORDER BY at, id LIMIT ?`)
      .all(...[occId, afterAt, afterAt, afterId, ...(like ? [like, like] : []), TRANSCRIPT_PAGE + 1]) as unknown as LineRow[];
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM meet_transcript WHERE occ_id = ? ${like ? "AND (text LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\')" : ''}`).get(...[occId, ...(like ? [like, like] : [])]) as { n: number }).n;
    const more = rows.length > TRANSCRIPT_PAGE;
    const page = rows.slice(0, TRANSCRIPT_PAGE);
    const last = page[page.length - 1];
    return { lines: page.map((r) => this.lineView(r)), next: more && last ? `${last.at}:${last.id}` : null, total };
  }

  /** The minutes of an occurrence, written now from all it has. */
  minutes(me: PublicUser, occurrenceId: unknown): Minutes {
    const o = this.d.threads.readable(me, occurrenceId);
    return this.minutesOf(me, o);
  }

  minutesOf(me: PublicUser | null, o: MeetOccurrence): Minutes {
    const spoken = this.db.prepare('SELECT * FROM meet_transcript WHERE occ_id = ? ORDER BY at, id LIMIT 6000').all(o.id) as unknown as LineRow[];
    const extra = this.d.threads.minutesInputs(me, o.id);
    const nameOf = (id: string) => this.d.activeUsers().find((u) => u.id === id)?.displayName ?? 'Someone';
    return writeMinutes({
      title: o.title, startedAt: o.startedAt, endedAt: o.endedAt ?? this.now(),
      lines: [...spoken.map((r) => ({ userId: r.user_id, name: r.name, at: r.at, text: r.text })), ...extra.chat.map((c) => ({ ...c, typed: true }))],
      agenda: extra.agenda, people: this.people(o.id), today: localDate(o.startedAt),
      logged: extra.actions.map((a) => ({ ref: `AP-${String(a.n).padStart(2, '0')}`, text: a.text, owner: a.ownerId ? nameOf(a.ownerId) : a.ownerName ?? '', due: a.due, done: a.status === 'done' })),
    });
  }

  /** For the recap: the transcript's first page, the minutes, and the suggestions still waiting. */
  forRecap(me: PublicUser, o: MeetOccurrence): { transcript: { lines: TranscriptLine[]; next: string | null; total: number }; minutes: Minutes; suggestions: SpokenSuggestion[] } {
    return { transcript: this.pageOf(o.id, '', ''), minutes: this.minutesOf(me, o), suggestions: this.open(o.id) };
  }

  private open(occId: string): SpokenSuggestion[] {
    return (this.db.prepare(`SELECT * FROM meet_suggestions WHERE occ_id = ? AND state = 'open' ORDER BY at`).all(occId) as unknown as SugRow[]).map((r) => this.sugView(r));
  }

  suggestions(me: PublicUser, d: Record<string, unknown>): { suggestions: SpokenSuggestion[] } {
    const o = this.d.threads.readable(me, d.occurrenceId);
    return { suggestions: this.open(o.id) };
  }

  /** Logged (the action point the app made from it) or dismissed, by someone who may keep the register. */
  answer(me: PublicUser, d: Record<string, unknown>, tell: (occ: MeetOccurrence) => string[]): SpokenSuggestion {
    const r = this.sugRow(d.id);
    if (!r) throw new ThreadError('That suggestion is gone.');
    const o = this.d.threads.readable(me, r.occ_id);
    if (!this.d.threads.mayLog(me, o.id)) throw new ThreadError('Only members of the meeting\'s thread keep its register.');
    const state = d.state === 'logged' ? 'logged' : d.state === 'dismissed' ? 'dismissed' : null;
    if (!state) throw new ThreadError('Log it or dismiss it.');
    if (r.state !== 'open') return this.sugView(r);
    this.db.prepare('UPDATE meet_suggestions SET state = ?, action_id = ?, answered_by = ?, answered_at = ? WHERE id = ?')
      .run(state, state === 'logged' && typeof d.actionId === 'string' ? d.actionId.slice(0, 40) : null, me.id, this.now(), r.id);
    const s = this.sugView(this.sugRow(r.id)!);
    this.d.audit(me.id, state === 'logged' ? 'meeting.suggestionLogged' : 'meeting.suggestionDismissed', o.convId, { occurrence: o.id });
    this.d.deliver(tell(o), 'meet.suggestionAnswered', s);
    return s;
  }

  // ------------------------------------------------------------ deleting lines (Hex's Labs: delete transcript lines)
  /** Lines go for good, with any action point heard in them; returns how many went. */
  deleteLines(me: PublicUser, d: Record<string, unknown>): number {
    const o = this.d.threads.readable(me, d.occurrenceId);
    const ids = Array.isArray(d.ids) ? [...new Set(d.ids.map(String))].slice(0, 2000) : [];
    if (!ids.length) return 0;
    const keeper = o.hostId === me.id || o.noteTakerId === me.id || me.role === 'owner' || me.role === 'admin';
    const rows = this.db.prepare(`SELECT id, user_id FROM meet_transcript WHERE occ_id = ? AND id IN (${ids.map(() => '?').join(',')})`).all(o.id, ...ids) as Array<{ id: string; user_id: string }>;
    const mine = rows.filter((r) => keeper || r.user_id === me.id);
    if (rows.length && !mine.length) throw new ThreadError('Only the organiser, the note-taker and administrators delete other people\'s lines.');
    const go = mine.map((r) => r.id);
    if (!go.length) return 0;
    const marks = go.map(() => '?').join(',');
    this.db.prepare(`DELETE FROM meet_suggestions WHERE occ_id = ? AND line_id IN (${marks})`).run(o.id, ...go);
    this.db.prepare(`DELETE FROM meet_transcript WHERE occ_id = ? AND id IN (${marks})`).run(o.id, ...go);
    this.d.audit(me.id, 'meeting.transcriptLinesDeleted', o.convId, { occurrence: o.id, lines: go.length });
    try { this.onLinesDeleted?.(o.id, go); } catch { /* the minutes are written again on the next read */ }
    return go.length;
  }

  /** Lines were deleted: the minutes are written again from what is left (hub.ts). */
  onLinesDeleted?: (occId: string, lineIds: string[]) => void;

  // ------------------------------------------------------------ retention
  /** Lines (and suggestions) older than the thread's retention go, unless the conversation is on hold. */
  purge(retention: { space: number | null; direct: number | null }, held: (convId: string) => boolean, now = this.now()): number {
    let total = 0;
    for (const [kind, days] of [['space', retention.space], ['direct', retention.direct]] as const) {
      if (days === null) continue;
      const cutoff = now - days * 86400_000;
      const convs = (this.db.prepare(`SELECT DISTINCT t.conv_id FROM meet_transcript t JOIN conversations c ON c.id = t.conv_id WHERE c.kind ${kind === 'direct' ? "= 'direct'" : "!= 'direct'"} AND t.at < ? LIMIT 500`).all(cutoff) as Array<{ conv_id: string }>)
        .map((r) => r.conv_id).filter((c) => !held(c));
      for (const c of convs) {
        total += Number(this.db.prepare('DELETE FROM meet_transcript WHERE conv_id = ? AND at < ?').run(c, cutoff).changes);
        this.db.prepare(`DELETE FROM meet_suggestions WHERE at < ? AND occ_id IN (SELECT id FROM meet_occurrences WHERE conv_id = ?)`).run(cutoff, c);
      }
    }
    return total;
  }
}

/** The lines minutes are written from: speech and the typed meeting chat, numbered in order (for meet-ai.ts). */
export function linesForAi(t: MeetTranscripts, db: DatabaseSync, threads: MeetThreads, occId: string): Array<AiLine & { id: string }> {
  const spoken = db.prepare('SELECT id, user_id, name, at, text FROM meet_transcript WHERE occ_id = ? ORDER BY at, id LIMIT 6000').all(occId) as Array<{ id: string; user_id: string; name: string; at: number; text: string }>;
  const typed = threads.minutesInputs(null, occId).chat;
  void t;
  return [...spoken.map((r) => ({ id: r.id, userId: r.user_id, speaker: r.name, at: r.at, text: r.text, typed: false })), ...typed.map((c, i) => ({ id: `chat-${i}`, userId: c.userId, speaker: c.name, at: c.at, text: c.text, typed: true }))]
    .sort((a, b) => a.at - b.at).map((l, i) => ({ ...l, n: i + 1 }));
}
