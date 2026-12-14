// Decision DNA on the hub (docs/MEETINGS.md, "Decision DNA"): the office's decision register (not the Decision messages: decisions.ts).
// Drafts come from a meeting's minutes (the language model's, checked, or the rules'); a member
// of the meeting's thread records one and it gets its number, DEC-2026-001, for good. Each record
// keeps who proposed and approved it, the lines that show it, documents, action points (its
// implementation follows them), and links to decisions on the same subject; later meetings that
// discuss the subject again are noted on it. Who may read a decision: members of its thread, those
// who attended its meeting, and the office's owners and administrators.
import type { DatabaseSync } from 'node:sqlite';
import { decisionRef, implementationOf, subjectScore, subjectWords, ulid } from '@dex/core';
import type {
  EventName, DecisionDocument, DecisionDraft, DecisionEvidence, DecisionLink, DecisionLinkKind, DecisionPage, DecisionPerson, DecisionRecord, DecisionStatus,
  ImplementationState, MeetOccurrence, Minutes, PublicUser,
} from '@dex/core';

export class DecisionError extends Error {}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS dna_decisions (
  id TEXT PRIMARY KEY, ref TEXT NOT NULL UNIQUE, year INTEGER NOT NULL, n INTEGER NOT NULL, statement TEXT NOT NULL, status TEXT NOT NULL,
  impl_manual TEXT, proposed TEXT, approved TEXT, occ_id TEXT, conv_id TEXT NOT NULL, meeting_title TEXT NOT NULL, decided_at INTEGER NOT NULL,
  evidence TEXT NOT NULL, documents TEXT NOT NULL, action_ids TEXT NOT NULL, source TEXT NOT NULL, created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dna_conv ON dna_decisions(conv_id, decided_at);
CREATE INDEX IF NOT EXISTS idx_dna_occ ON dna_decisions(occ_id);
CREATE TABLE IF NOT EXISTS dna_seq (year INTEGER PRIMARY KEY, next INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS dna_links (a TEXT NOT NULL, b TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, by_id TEXT NOT NULL, PRIMARY KEY (a, b));
CREATE TABLE IF NOT EXISTS dna_drafts (
  id TEXT PRIMARY KEY, occ_id TEXT NOT NULL, statement TEXT NOT NULL, status TEXT NOT NULL, proposed TEXT, approved TEXT, at INTEGER NOT NULL,
  evidence TEXT NOT NULL, source TEXT NOT NULL, related TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open', record_id TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dna_drafts_occ ON dna_drafts(occ_id, state);
CREATE TABLE IF NOT EXISTS dna_mentions (occ_id TEXT NOT NULL, decision_id TEXT NOT NULL, score REAL NOT NULL, at INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY (occ_id, decision_id));
`;

interface Row {
  id: string; ref: string; statement: string; status: DecisionStatus; impl_manual: ImplementationState | null; proposed: string | null; approved: string | null;
  occ_id: string | null; conv_id: string; meeting_title: string; decided_at: number; evidence: string; documents: string; action_ids: string;
  source: DecisionRecord['source']; created_by: string; created_at: number; updated_at: number;
}
interface DraftRow { id: string; occ_id: string; statement: string; status: DecisionStatus; proposed: string | null; approved: string | null; at: number; evidence: string; source: 'ai' | 'speech'; related: string; state: DecisionDraft['state']; record_id: string | null }

export interface DecisionDeps {
  db: DatabaseSync;
  occurrence(id: string): MeetOccurrence | null;
  /** May read the occurrence's recap (member, attendee, organiser). */
  mayReadOcc(me: PublicUser, occId: string): boolean;
  isMember(convId: string, userId: string): boolean;
  members(convId: string): string[];
  deliver(userIds: string[], name: EventName, data: unknown): void;
  /** Its people by name: colleagues, and the occurrence's guests. */
  findPerson(name: string, occId: string | null): DecisionPerson;
  /** Action point statuses (open, done, dropped) by id. */
  actionStatuses(ids: string[]): Array<{ id: string; status: 'open' | 'done' | 'dropped' }>;
  /** Optional: the language model's view of how two decisions relate. */
  judge?(a: string, b: string): Promise<DecisionLinkKind | 'unrelated'>;
  audit(actor: string | null, action: string, target: string | null, meta?: Record<string, unknown>): void;
  now?(): number;
}

const parse = <T>(s: string | null, d: T): T => { if (!s) return d; try { return JSON.parse(s) as T; } catch { return d; } };
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const STATUSES: DecisionStatus[] = ['approved', 'rejected', 'deferred', 'superseded'];
const IMPL: ImplementationState[] = ['pending', 'in-progress', 'done', 'not-needed'];
const KINDS: DecisionLinkKind[] = ['related', 'supersedes', 'superseded-by', 'conflicts'];
/** Documents as a client sent them, made safe to keep. */
const docs = (v: unknown): DecisionDocument[] => (Array.isArray(v) ? v.slice(0, 50).filter((x): x is DecisionDocument => !!x && typeof x === 'object').map((x) => ({ kind: (['file', 'path', 'ref'] as const).includes(x.kind) ? x.kind : 'ref', id: typeof x.id === 'string' ? x.id : null, name: clean(x.name, 300) })).filter((x) => x.name) : []);
const back: Record<DecisionLinkKind, DecisionLinkKind> = { related: 'related', supersedes: 'superseded-by', 'superseded-by': 'supersedes', conflicts: 'conflicts' };

export class Decisions {
  private readonly d: DecisionDeps;
  private readonly db: DatabaseSync;

  constructor(d: DecisionDeps) {
    this.d = d;
    this.db = d.db;
    this.db.exec(SCHEMA);
  }

  private now(): number { return this.d.now?.() ?? Date.now(); }

  private isAdmin(me: PublicUser): boolean { return me.role === 'owner' || me.role === 'admin'; }

  private mayRead(me: PublicUser, r: Pick<Row, 'conv_id' | 'occ_id'>): boolean {
    return this.isAdmin(me) || this.d.isMember(r.conv_id, me.id) || (!!r.occ_id && this.d.mayReadOcc(me, r.occ_id));
  }

  private mayRecord(me: PublicUser, convId: string): boolean {
    return me.role !== 'guest' && me.role !== 'bot' && (this.d.isMember(convId, me.id) || this.isAdmin(me));
  }

  private mayEdit(me: PublicUser, r: Row): boolean {
    if (me.role === 'guest' || me.role === 'bot') return false;
    const host = r.occ_id ? this.d.occurrence(r.occ_id)?.hostId : null;
    return r.created_by === me.id || host === me.id || this.isAdmin(me);
  }

  private row(id: unknown): Row | undefined {
    return typeof id === 'string' ? this.db.prepare('SELECT * FROM dna_decisions WHERE id = ? OR ref = ?').get(id, id.toUpperCase()) as Row | undefined : undefined;
  }

  private links(id: string, can: (r: Pick<Row, 'conv_id' | 'occ_id'>) => boolean): DecisionLink[] {
    return (this.db.prepare(`SELECT l.kind, l.at, d.id, d.ref, d.statement, d.conv_id, d.occ_id FROM dna_links l JOIN dna_decisions d ON d.id = l.b WHERE l.a = ? ORDER BY l.at`).all(id) as Array<{ kind: DecisionLinkKind; at: number; id: string; ref: string; statement: string; conv_id: string; occ_id: string | null }>)
      .filter(can).map((x) => ({ id: x.id, ref: x.ref, statement: x.statement, kind: x.kind, at: x.at }));
  }

  /**
   * A record as one person may see it: links to decisions they may not read are left out. Without
   * a reader (an event sent to the whole thread) only links within the same thread are carried.
   */
  private view(r: Row, me?: PublicUser): DecisionRecord {
    const actionIds = parse<string[]>(r.action_ids, []);
    return {
      id: r.id, ref: r.ref, statement: r.statement, status: r.status,
      implementation: r.status === 'approved' ? implementationOf(this.d.actionStatuses(actionIds), r.impl_manual) : 'not-needed',
      proposedBy: parse<DecisionPerson | null>(r.proposed, null), approvedBy: parse<DecisionPerson | null>(r.approved, null),
      occurrenceId: r.occ_id, convId: r.conv_id, meetingTitle: r.meeting_title, decidedAt: r.decided_at,
      evidence: parse<DecisionEvidence[]>(r.evidence, []), documents: parse<DecisionDocument[]>(r.documents, []), actionIds,
      links: this.links(r.id, me ? (x) => this.mayRead(me, x) : (x) => x.conv_id === r.conv_id), source: r.source, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
    };
  }

  /** A draft; the earlier decisions it points at are only those its reader may read (for an event: those of the same thread). */
  private draftView(r: DraftRow, me?: PublicUser): DecisionDraft {
    const conv = me ? null : this.d.occurrence(r.occ_id)?.convId;
    const related = parse<DecisionDraft['related']>(r.related, []).filter((x) => { const o = this.row(x.id); return !!o && (me ? this.mayRead(me, o) : o.conv_id === conv); });
    return {
      id: r.id, occurrenceId: r.occ_id, statement: r.statement, status: r.status, proposedBy: parse(r.proposed, null), approvedBy: parse(r.approved, null),
      at: r.at, evidence: parse(r.evidence, []), source: r.source, related, state: r.state, recordId: r.record_id,
    };
  }

  // ------------------------------------------------------------ same subject
  private df(): { df: Map<string, number>; n: number; all: Array<{ id: string; ref: string; statement: string; conv_id: string; occ_id: string | null }> } {
    const all = this.db.prepare('SELECT id, ref, statement, conv_id, occ_id FROM dna_decisions ORDER BY decided_at DESC LIMIT 5000').all() as Array<{ id: string; ref: string; statement: string; conv_id: string; occ_id: string | null }>;
    const df = new Map<string, number>();
    for (const r of all) for (const w of new Set(subjectWords(r.statement))) df.set(w, (df.get(w) ?? 0) + 1);
    return { df, n: all.length, all };
  }

  /** Earlier decisions on what looks like the same subject, best first. */
  similar(text: string, exceptId: string | null = null, min = 0.25, max = 3): Array<{ id: string; ref: string; statement: string; score: number }> {
    const { df, n, all } = this.df();
    return all.filter((r) => r.id !== exceptId).map((r) => ({ id: r.id, ref: r.ref, statement: r.statement, score: +subjectScore(text, r.statement, df, n).toFixed(3) }))
      .filter((x) => x.score >= min).sort((a, b) => b.score - a.score).slice(0, max);
  }

  // ------------------------------------------------------------ drafts from a meeting's minutes
  /**
   * The decisions in an occurrence's minutes become drafts (approved and turned-down ones; those
   * left open are open questions). Its topics are noted on earlier decisions they discuss again.
   */
  async fromMinutes(occ: MeetOccurrence, m: Minutes, lines: Array<{ at: number; speaker: string; text: string; id?: string }>, source: 'ai' | 'speech'): Promise<DecisionDraft[]> {
    const made: DecisionDraft[] = [];
    // the five lines nearest the decision, in the order they were said
    const evidence = (at: number): DecisionEvidence[] => lines.filter((l) => Math.abs(l.at - at) <= 45_000).sort((x, y) => Math.abs(x.at - at) - Math.abs(y.at - at)).slice(0, 5).sort((x, y) => x.at - y.at)
      .map((l) => ({ at: l.at, speaker: l.speaker, text: l.text.slice(0, 400), lineId: l.id ?? null }));
    // minutes written again replace the drafts nobody has answered; recorded and dismissed ones stay answered
    const stale = this.db.prepare(`SELECT * FROM dna_drafts WHERE occ_id = ? AND state = 'open'`).all(occ.id) as unknown as DraftRow[];
    if (stale.length) {
      this.db.prepare(`DELETE FROM dna_drafts WHERE occ_id = ? AND state = 'open'`).run(occ.id);
      for (const r of stale) this.d.deliver(this.d.members(occ.convId), 'dec.draftAnswered', { ...this.draftView(r), state: 'dismissed' });
    }
    const had = (this.db.prepare('SELECT statement FROM dna_drafts WHERE occ_id = ?').all(occ.id) as Array<{ statement: string }>).map((r) => r.statement);
    for (const p of m.decisions) {
      const status: DecisionStatus | null = p.status === 'rejected' ? 'rejected' : p.status === 'deferred' ? null : 'approved';
      if (!status) continue;
      if (had.some((s) => subjectScore(s, p.text, new Map(), 1) > 0.7)) continue;
      const related = await this.relate(p.text, null);
      const id = ulid();
      const proposed = p.proposedBy ? this.d.findPerson(p.proposedBy, occ.id) : null;
      const approved = p.approvedBy ? this.d.findPerson(p.approvedBy, occ.id) : null;
      this.db.prepare(`INSERT INTO dna_drafts (id, occ_id, statement, status, proposed, approved, at, evidence, source, related, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, occ.id, p.text.slice(0, 500), status, proposed ? JSON.stringify(proposed) : null, approved ? JSON.stringify(approved) : null, p.at, JSON.stringify(evidence(p.at)), source, JSON.stringify(related), this.now());
      const v = this.draftView(this.db.prepare('SELECT * FROM dna_drafts WHERE id = ?').get(id) as unknown as DraftRow);
      made.push(v);
      had.push(p.text); // the same decision written twice in one set of minutes is one draft
    }
    // the meeting discussed earlier decisions' subjects again
    // (in its topics, or in what it decided or left open on the same subject; written afresh with the minutes)
    this.db.prepare('DELETE FROM dna_mentions WHERE occ_id = ?').run(occ.id);
    const again = [
      ...m.topics.map((t) => ({ text: `${t.title}. ${t.points.map((p) => p.text).join(' ')}`, at: t.from, note: `${t.title}: ${t.points[0]?.text ?? ''}`, min: 0.3 })),
      ...m.decisions.map((p) => ({ text: p.text, at: p.at, note: p.text, min: 0.25 })),
    ];
    for (const t of again) {
      for (const s of this.similar(t.text, null, t.min, 5)) {
        this.db.prepare('INSERT OR IGNORE INTO dna_mentions (occ_id, decision_id, score, at, text) VALUES (?, ?, ?, ?, ?)').run(occ.id, s.id, s.score, t.at, t.note.slice(0, 400));
      }
    }
    for (const v of made) this.d.deliver(this.d.members(occ.convId), 'dec.draft', v);
    return made;
  }

  /** The closest earlier decisions, and (when the model is there) how each relates. */
  private async relate(text: string, exceptId: string | null): Promise<DecisionDraft['related']> {
    const sim = this.similar(text, exceptId);
    const out: DecisionDraft['related'] = [];
    for (const s of sim) {
      let kind: DecisionLinkKind | 'unrelated' = 'related';
      if (this.d.judge) { try { kind = await this.d.judge(text, s.statement); } catch { kind = 'related'; } }
      if (kind !== 'unrelated') out.push({ ...s, kind });
    }
    return out;
  }

  drafts(me: PublicUser, occurrenceId: unknown): { drafts: DecisionDraft[] } {
    if (typeof occurrenceId !== 'string' || !this.d.mayReadOcc(me, occurrenceId)) throw new DecisionError('No recap for that meeting.');
    return { drafts: (this.db.prepare(`SELECT * FROM dna_drafts WHERE occ_id = ? AND state = 'open' ORDER BY at`).all(occurrenceId) as unknown as DraftRow[]).map((r) => this.draftView(r, me)) };
  }

  dismiss(me: PublicUser, d: Record<string, unknown>): DecisionDraft {
    const r = this.db.prepare('SELECT * FROM dna_drafts WHERE id = ?').get(String(d.draftId ?? '')) as DraftRow | undefined;
    const occ = r ? this.d.occurrence(r.occ_id) : null;
    if (!r || !occ) throw new DecisionError('That draft is gone.');
    if (!this.mayRecord(me, occ.convId)) throw new DecisionError('Only members of the meeting\'s thread keep its decisions.');
    if (r.state === 'open') this.db.prepare(`UPDATE dna_drafts SET state = 'dismissed' WHERE id = ?`).run(r.id);
    const v = this.draftView(this.db.prepare('SELECT * FROM dna_drafts WHERE id = ?').get(r.id) as unknown as DraftRow);
    this.d.deliver(this.d.members(occ.convId), 'dec.draftAnswered', v);
    return v;
  }

  // ------------------------------------------------------------ recording
  record(me: PublicUser, d: Record<string, unknown>): DecisionRecord {
    const draft = typeof d.draftId === 'string' ? this.db.prepare('SELECT * FROM dna_drafts WHERE id = ?').get(d.draftId) as DraftRow | undefined : undefined;
    if (d.draftId && !draft) throw new DecisionError('That draft is gone.');
    if (draft && draft.state === 'recorded' && draft.record_id) return this.view(this.row(draft.record_id)!, me);
    const occId = draft?.occ_id ?? (typeof d.occurrenceId === 'string' ? d.occurrenceId : null);
    const occ = occId ? this.d.occurrence(occId) : null;
    const convId = occ?.convId ?? (typeof d.convId === 'string' ? d.convId : '');
    if (!convId) throw new DecisionError('Say which meeting or conversation it belongs to.');
    if (!this.mayRecord(me, convId)) throw new DecisionError('Only members of the meeting\'s thread keep its decisions.');
    const statement = clean(d.statement, 500) || draft?.statement || '';
    if (statement.length < 4) throw new DecisionError('Write what was decided.');
    const status: DecisionStatus = STATUSES.includes(d.status as DecisionStatus) ? d.status as DecisionStatus : draft?.status ?? 'approved';
    const person = (v: unknown, fallback: string | null): string | null => {
      if (v === null) return null;
      if (v && typeof v === 'object') { const p = v as DecisionPerson; const name = clean(p.name, 80); return name ? JSON.stringify({ id: typeof p.id === 'string' ? p.id : null, name }) : null; }
      return fallback;
    };
    const t = this.now();
    const year = new Date(draft?.at ?? t).getFullYear();
    const actionIds = Array.isArray(d.actionIds) ? [...new Set(d.actionIds.map(String))].slice(0, 50) : [];
    const documents = docs(d.documents);
    const touched: string[] = [];
    const id = ulid();
    let ref = '';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT OR IGNORE INTO dna_seq (year, next) VALUES (?, 1)').run(year);
      const n = (this.db.prepare('SELECT next FROM dna_seq WHERE year = ?').get(year) as { next: number }).next;
      this.db.prepare('UPDATE dna_seq SET next = next + 1 WHERE year = ?').run(year);
      ref = decisionRef(year, n);
      this.db.prepare(`INSERT INTO dna_decisions (id, ref, year, n, statement, status, impl_manual, proposed, approved, occ_id, conv_id, meeting_title, decided_at, evidence, documents, action_ids, source, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, ref, year, n, statement, status, person(d.proposedBy, draft?.proposed ?? null), person(d.approvedBy, draft?.approved ?? null), occId, convId,
          occ?.title ?? 'Conversation', draft?.at ?? t, draft?.evidence ?? '[]', JSON.stringify(documents), JSON.stringify(actionIds), draft ? draft.source : 'register', me.id, t, t);
      if (draft) this.db.prepare(`UPDATE dna_drafts SET state = 'recorded', record_id = ? WHERE id = ?`).run(id, draft.id);
      for (const l of Array.isArray(d.links) ? (d.links as Array<{ id: string; kind: DecisionLinkKind }>).slice(0, 10) : []) {
        const o = l && typeof l === 'object' ? this.row(l.id) : undefined; // only to a decision its recorder may read
        if (o && this.mayRead(me, o)) { const ch = this.link(id, o.id, l.kind, me.id); if (ch) touched.push(ch); }
      }
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    this.d.audit(me.id, 'decision.recorded', convId, { ref });
    this.d.deliver(this.d.members(convId), 'dec.updated', this.view(this.row(id)!));
    this.changed(touched);
    if (draft) this.d.deliver(this.d.members(convId), 'dec.draftAnswered', this.draftView(this.db.prepare('SELECT * FROM dna_drafts WHERE id = ?').get(draft.id) as unknown as DraftRow));
    return this.view(this.row(id)!, me);
  }

  /** Decisions another one's link changed (now superseded): their threads are told too. */
  private changed(ids: string[]): void {
    for (const id of new Set(ids)) { const r = this.row(id); if (r) this.d.deliver(this.d.members(r.conv_id), 'dec.updated', this.view(r)); }
  }

  /**
   * Link both ways. A decision replaced by a newer one says so, but only a decision that stands
   * replaces another: a proposal turned down or put off changes nothing. Returns the decision
   * whose outcome changed, if one did.
   */
  private link(a: string, b: string, kind: DecisionLinkKind, by: string): string | null {
    const ra = this.row(a);
    const rb = this.row(b); // by id or by number (DEC-2026-001): the link is kept by id
    if (!ra || !rb || ra.id === rb.id || !KINDS.includes(kind)) return null;
    const t = this.now();
    this.db.prepare('INSERT OR REPLACE INTO dna_links (a, b, kind, at, by_id) VALUES (?, ?, ?, ?, ?)').run(ra.id, rb.id, kind, t, by);
    this.db.prepare('INSERT OR REPLACE INTO dna_links (a, b, kind, at, by_id) VALUES (?, ?, ?, ?, ?)').run(rb.id, ra.id, back[kind], t, by);
    const [newer, older] = kind === 'supersedes' ? [ra, rb] : kind === 'superseded-by' ? [rb, ra] : [null, null];
    if (!newer || !older || newer.status !== 'approved' || older.status === 'superseded') return null;
    this.db.prepare(`UPDATE dna_decisions SET status = 'superseded', updated_at = ? WHERE id = ?`).run(t, older.id);
    return older.id;
  }

  update(me: PublicUser, d: Record<string, unknown>): DecisionRecord {
    const r = this.row(d.id);
    if (!r || !this.mayRead(me, r)) throw new DecisionError('Decision not found.');
    if (!this.mayEdit(me, r)) throw new DecisionError('Only whoever recorded it, the meeting\'s organiser and administrators change a decision.');
    const t = this.now();
    if (typeof d.statement === 'string') { const s = clean(d.statement, 500); if (s.length >= 4) this.db.prepare('UPDATE dna_decisions SET statement = ? WHERE id = ?').run(s, r.id); }
    if (STATUSES.includes(d.status as DecisionStatus)) this.db.prepare('UPDATE dna_decisions SET status = ? WHERE id = ?').run(d.status as string, r.id);
    if (IMPL.includes(d.implementation as ImplementationState)) this.db.prepare('UPDATE dna_decisions SET impl_manual = ? WHERE id = ?').run(d.implementation as string, r.id);
    if (Array.isArray(d.actionIds)) this.db.prepare('UPDATE dna_decisions SET action_ids = ? WHERE id = ?').run(JSON.stringify([...new Set(d.actionIds.map(String))].slice(0, 50)), r.id);
    if (Array.isArray(d.documents)) this.db.prepare('UPDATE dna_decisions SET documents = ? WHERE id = ?').run(JSON.stringify(docs(d.documents)), r.id);
    const lk = d.link as { id?: string; kind?: DecisionLinkKind } | null | undefined;
    const touched: string[] = [];
    if (lk?.id && lk.kind) { const o = this.row(lk.id); if (o && this.mayRead(me, o)) { const ch = this.link(r.id, o.id, lk.kind, me.id); if (ch && ch !== r.id) touched.push(ch); } }
    if (typeof d.unlink === 'string') { this.db.prepare('DELETE FROM dna_links WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)').run(r.id, d.unlink, d.unlink, r.id); }
    this.db.prepare('UPDATE dna_decisions SET updated_at = ? WHERE id = ?').run(t, r.id);
    this.d.audit(me.id, 'decision.changed', r.conv_id, { ref: r.ref });
    this.d.deliver(this.d.members(r.conv_id), 'dec.updated', this.view(this.row(r.id)!));
    this.changed(touched);
    return this.view(this.row(r.id)!, me);
  }

  /** Transcript lines were deleted for good: what they said leaves the drafts and records that quoted them. */
  forgetLines(occId: string, lineIds: string[]): void {
    const gone = new Set(lineIds);
    for (const table of ['dna_drafts', 'dna_decisions'] as const) {
      for (const r of this.db.prepare(`SELECT id, evidence FROM ${table} WHERE occ_id = ?`).all(occId) as Array<{ id: string; evidence: string }>) {
        const ev = parse<DecisionEvidence[]>(r.evidence, []);
        const kept = ev.filter((e) => !e.lineId || !gone.has(e.lineId));
        if (kept.length !== ev.length) this.db.prepare(`UPDATE ${table} SET evidence = ? WHERE id = ?`).run(JSON.stringify(kept), r.id);
      }
    }
  }

  // ------------------------------------------------------------ reading
  list(me: PublicUser, d: Record<string, unknown>): { decisions: DecisionRecord[]; next: string | null } {
    const where: string[] = ['1 = 1'];
    const args: Array<string | number> = [];
    const q = clean(d.q, 120);
    if (q) {
      const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      where.push(`(statement LIKE ? ESCAPE '\\' OR ref LIKE ? ESCAPE '\\' OR meeting_title LIKE ? ESCAPE '\\' OR proposed LIKE ? ESCAPE '\\' OR approved LIKE ? ESCAPE '\\' OR evidence LIKE ? ESCAPE '\\' OR documents LIKE ? ESCAPE '\\')`);
      args.push(like, like, like, like, like, like, like);
    }
    if (STATUSES.includes(d.status as DecisionStatus)) { where.push('status = ?'); args.push(d.status as string); }
    if (typeof d.convId === 'string') { where.push('conv_id = ?'); args.push(d.convId); }
    if (typeof d.occurrenceId === 'string') { where.push('occ_id = ?'); args.push(d.occurrenceId); }
    if (typeof d.personId === 'string') { where.push('(proposed LIKE ? OR approved LIKE ? OR created_by = ?)'); args.push(`%"${d.personId}"%`, `%"${d.personId}"%`, d.personId); }
    if (typeof d.before === 'string') { where.push('(decided_at || id) < ?'); args.push(d.before); }
    const out: DecisionRecord[] = [];
    let next: string | null = null;
    // read until a page of decisions this person may read is full, however many others lie between
    for (const r of this.db.prepare(`SELECT * FROM dna_decisions WHERE ${where.join(' AND ')} ORDER BY decided_at DESC, id DESC`).iterate(...args) as unknown as Iterable<Row>) {
      if (!this.mayRead(me, r)) continue;
      const v = this.view(r, me);
      if (d.status === 'open' && !(v.status === 'approved' && v.implementation !== 'done' && v.implementation !== 'not-needed')) continue;
      if (out.length === 100) { next = `${out[out.length - 1].decidedAt}${out[out.length - 1].id}`; break; }
      out.push(v);
    }
    return { decisions: out, next };
  }

  get(me: PublicUser, d: Record<string, unknown>): DecisionPage {
    const r = this.row(d.id ?? d.ref);
    if (!r || !this.mayRead(me, r)) throw new DecisionError('Decision not found.');
    const record = this.view(r, me);
    const linked = record.links.map((l) => this.row(l.id)).filter((x): x is Row => !!x && this.mayRead(me, x)).map((x) => this.view(x, me));
    const discussed = (this.db.prepare('SELECT m.*, o.title FROM dna_mentions m JOIN meet_occurrences o ON o.id = m.occ_id WHERE m.decision_id = ? ORDER BY m.at').all(r.id) as Array<{ occ_id: string; title: string; at: number; text: string; score: number }>)
      .filter((m) => m.occ_id !== r.occ_id && this.d.mayReadOcc(me, m.occ_id)).map((m) => ({ occurrenceId: m.occ_id, title: m.title, at: m.at, text: m.text, score: m.score }));
    return { record, linked, discussed, mayEdit: this.mayEdit(me, r) };
  }

  /** For the recap: the occurrence's records and the drafts still waiting. */
  /** Every decision this person may read (the office graph scores them). */
  visible(me: PublicUser): DecisionRecord[] {
    return (this.db.prepare('SELECT * FROM dna_decisions ORDER BY decided_at DESC LIMIT 5000').all() as unknown as Row[]).filter((r) => this.mayRead(me, r)).map((r) => this.view(r, me));
  }

  forRecap(me: PublicUser, occId: string): { records: DecisionRecord[]; drafts: DecisionDraft[] } {
    const records = (this.db.prepare('SELECT * FROM dna_decisions WHERE occ_id = ? ORDER BY decided_at').all(occId) as unknown as Row[]).filter((r) => this.mayRead(me, r)).map((r) => this.view(r, me));
    return { records, drafts: this.drafts(me, occId).drafts };
  }
}
