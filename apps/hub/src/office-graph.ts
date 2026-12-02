// The Office Intelligence Graph on the hub (core/graph.ts): a question ("FST isometric
// submission") becomes a dossier: the meetings where it was discussed (the lines themselves,
// found through a full-text index of every transcript), the thread messages, decisions, action
// points and documents about it, the people involved, all in time order, with what slipped, what
// is still open, the latest status and contradictions. Only what the asker may read. The office
// model can write an answer from it; every sentence must cite snippets that support it.
import type { DatabaseSync } from 'node:sqlite';
import { isSealed } from '@dex/core/e2e';
import { occurrenceNo, subjectScore, subjectWords } from '@dex/core';
import type {
  DecisionRecord, Dossier, GraphAction, GraphAnswer, GraphDocument, GraphEvent, GraphMeeting, GraphPerson, GraphSnippet, MeetOccurrence, Minutes, PublicUser,
} from '@dex/core';
import type { ChatMessage } from './llm.ts';

const SCHEMA = `
CREATE VIRTUAL TABLE IF NOT EXISTS meet_transcript_fts USING fts5(text, line_id UNINDEXED, occ_id UNINDEXED, tokenize = 'porter unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS meet_transcript_fts_in AFTER INSERT ON meet_transcript BEGIN
  INSERT INTO meet_transcript_fts (text, line_id, occ_id) VALUES (new.text, new.id, new.occ_id);
END;
CREATE TRIGGER IF NOT EXISTS meet_transcript_fts_out AFTER DELETE ON meet_transcript BEGIN
  DELETE FROM meet_transcript_fts WHERE line_id = old.id;
END;
CREATE TABLE IF NOT EXISTS graph_vec (kind TEXT NOT NULL, ref_id TEXT NOT NULL, occ_id TEXT, vec BLOB NOT NULL, PRIMARY KEY (kind, ref_id));
CREATE TRIGGER IF NOT EXISTS graph_vec_line_out AFTER DELETE ON meet_transcript BEGIN
  DELETE FROM graph_vec WHERE kind = 'line' AND ref_id = old.id;
END;
`;

/** Meaning: a line or decision this close to the question (cosine) counts even when its words differ. */
const NEAR = 0.62;

export interface GraphDeps {
  db: DatabaseSync;
  occurrence(id: string): MeetOccurrence | null;
  canReadOcc(me: PublicUser, occId: string): boolean;
  isMember(convId: string, userId: string): boolean;
  userById(id: string): PublicUser | null;
  decisions(me: PublicUser): DecisionRecord[];
  minutes(occId: string): Minutes | null;
  llm: { available(): boolean; json<T>(m: ChatMessage[], schema: Record<string, unknown>, o?: { maxTokens?: number; timeoutMs?: number }): Promise<T> } | null;
  aiOn(): boolean;
  /** Vectors by meaning (the embedding model on the hub), when it is there. */
  embedder: { available(): boolean; embed(texts: string[]): Promise<number[][]> } | null;
  model(): string;
}

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const ftsQuery = (terms: string[]) => terms.map((t) => `"${t.replace(/"/g, '')}"${t.length >= 4 && !/\d/.test(t) ? '*' : ''}`).join(' OR ');

export class OfficeGraph {
  private readonly d: GraphDeps;
  private readonly db: DatabaseSync;

  constructor(d: GraphDeps) {
    this.d = d;
    this.db = d.db;
    this.db.exec(SCHEMA);
    // the index of transcripts kept before it existed
    const have = (this.db.prepare('SELECT COUNT(*) AS n FROM meet_transcript_fts').get() as { n: number }).n;
    if (!have) this.db.exec('INSERT INTO meet_transcript_fts (text, line_id, occ_id) SELECT text, id, occ_id FROM meet_transcript');
  }

  // ------------------------------------------------------------ meaning (embeddings)
  private vecs: { kind: string[]; id: string[]; occ: Array<string | null>; v: Int8Array[] } | null = null;
  private dims = 0;

  private load(): NonNullable<OfficeGraph['vecs']> {
    if (this.vecs) return this.vecs;
    const v: NonNullable<OfficeGraph['vecs']> = { kind: [], id: [], occ: [], v: [] };
    for (const r of this.db.prepare('SELECT kind, ref_id, occ_id, vec FROM graph_vec').all() as Array<{ kind: string; ref_id: string; occ_id: string | null; vec: Uint8Array }>) {
      v.kind.push(r.kind); v.id.push(r.ref_id); v.occ.push(r.occ_id); v.v.push(new Int8Array(r.vec.buffer, r.vec.byteOffset, r.vec.byteLength));
      this.dims ||= r.vec.byteLength;
    }
    this.vecs = v;
    return v;
  }

  /** Index what is new (transcript lines, decisions) a batch at a time; returns how many. */
  async indexSome(batch = 64): Promise<number> {
    const e = this.d.embedder;
    if (!e?.available() || !this.d.aiOn()) return 0;
    const todo = [
      ...(this.db.prepare(`SELECT 'line' AS kind, t.id, t.occ_id, t.text FROM meet_transcript t LEFT JOIN graph_vec g ON g.kind = 'line' AND g.ref_id = t.id WHERE g.ref_id IS NULL AND length(t.text) > 12 ORDER BY t.created_at LIMIT ?`).all(batch) as Array<{ kind: string; id: string; occ_id: string | null; text: string }>),
      ...(this.db.prepare(`SELECT 'decision' AS kind, d.id, d.occ_id, d.statement AS text FROM dna_decisions d LEFT JOIN graph_vec g ON g.kind = 'decision' AND g.ref_id = d.id WHERE g.ref_id IS NULL LIMIT ?`).all(16) as Array<{ kind: string; id: string; occ_id: string | null; text: string }>),
    ];
    if (!todo.length) return 0;
    const out = await e.embed(todo.map((t) => `search_document: ${t.text}`));
    const put = this.db.prepare('INSERT OR REPLACE INTO graph_vec (kind, ref_id, occ_id, vec) VALUES (?, ?, ?, ?)');
    const vecs = this.load();
    todo.forEach((t, i) => {
      const q = Int8Array.from(out[i], (x) => Math.max(-127, Math.min(127, Math.round(x * 127))));
      put.run(t.kind, t.id, t.occ_id, new Uint8Array(q.buffer));
      vecs.kind.push(t.kind); vecs.id.push(t.id); vecs.occ.push(t.occ_id); vecs.v.push(q);
      this.dims ||= q.length;
    });
    return todo.length;
  }

  /** What is closest in meaning to the question, by kind (lines, decisions), with how close. */
  private async near(q: string): Promise<{ lines: Map<string, number>; decisions: Map<string, number> } | null> {
    const e = this.d.embedder;
    if (!e?.available() || !this.d.aiOn() || !q) return null;
    const vecs = this.load();
    if (!vecs.v.length) return null;
    const [qv] = await e.embed([`search_query: ${q}`]);
    const scored: Array<{ i: number; s: number }> = [];
    for (let i = 0; i < vecs.v.length; i++) {
      const v = vecs.v[i];
      if (v.length !== qv.length) continue;
      let dot = 0;
      for (let k = 0; k < v.length; k++) dot += v[k] * qv[k];
      const s = dot / 127;
      if (s >= NEAR) scored.push({ i, s });
    }
    scored.sort((a, b) => b.s - a.s);
    const lines = new Map<string, number>(), decisions = new Map<string, number>();
    for (const { i, s } of scored.slice(0, 300)) (vecs.kind[i] === 'line' ? lines : decisions).set(vecs.id[i], s);
    return { lines, decisions };
  }

  /** The dossier, with meaning as well as words when the embedding model is there. */
  async askNear(me: PublicUser, qRaw: unknown): Promise<Dossier> {
    const q = typeof qRaw === 'string' ? qRaw.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    let near: Awaited<ReturnType<OfficeGraph['near']>> = null;
    try { near = await this.near(q); } catch { near = null; }
    return this.ask(me, q, near);
  }

  ask(me: PublicUser, qRaw: unknown, near: { lines: Map<string, number>; decisions: Map<string, number> } | null = null): Dossier {
    const q = typeof qRaw === 'string' ? qRaw.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    const terms = [...new Set(subjectWords(q))].slice(0, 12);
    const empty: Dossier = { q, meetings: [], people: [], decisions: [], actions: [], documents: [], messages: [], timeline: [], delays: [], unresolved: [], latest: null, conflicts: [], canAnswer: false };
    if (!terms.length) return empty;
    const match = ftsQuery(terms);
    const has = (text: string) => { const w = new Set(subjectWords(text)); return terms.filter((t) => w.has(t) || [...w].some((x) => x.startsWith(t) && t.length >= 4)).length; };
    // enough of the question's words: all of a short one, most of a long one
    const need = Math.max(1, Math.ceil(terms.length * (terms.length <= 2 ? 1 : 0.5)));

    // ---- what was said in meetings
    const readable = new Map<string, boolean>();
    const mayOcc = (id: string) => { if (!readable.has(id)) readable.set(id, this.d.canReadOcc(me, id)); return readable.get(id)!; };
    const lines = this.db.prepare(`SELECT t.id, t.occ_id, t.user_id, t.name, t.guest, t.at, t.text, bm25(meet_transcript_fts) AS rank FROM meet_transcript_fts f JOIN meet_transcript t ON t.id = f.line_id
      WHERE meet_transcript_fts MATCH ? ORDER BY rank LIMIT 600`).all(match) as Array<{ id: string; occ_id: string; user_id: string; name: string; guest: number; at: number; text: string; rank: number }>;
    // lines that mean it in other words
    const seen = new Set(lines.map((l) => l.id));
    const extra = near ? [...near.lines.keys()].filter((id) => !seen.has(id)).slice(0, 200) : [];
    if (extra.length) lines.push(...(this.db.prepare(`SELECT id, occ_id, user_id, name, guest, at, text, 0 AS rank FROM meet_transcript WHERE id IN (${extra.map(() => '?').join(',')})`).all(...extra) as typeof lines));
    const meaning = (id: string) => near?.lines.get(id) ?? 0;
    const byOcc = new Map<string, GraphMeeting>();
    const people = new Map<string, GraphPerson>();
    const person = (userId: string | null, name: string, guest: boolean, role: string) => {
      const key = userId ?? `~${name.toLowerCase()}`;
      const p = people.get(key) ?? { userId, name, guest, count: 0, roles: [] };
      p.count++;
      if (!p.roles.includes(role)) p.roles.push(role);
      people.set(key, p);
    };
    for (const l of lines) {
      if ((has(l.text) < need && meaning(l.id) < NEAR) || !mayOcc(l.occ_id)) continue;
      const o = this.d.occurrence(l.occ_id);
      if (!o) continue;
      const m = byOcc.get(o.id) ?? { occurrenceId: o.id, title: o.title, no: occurrenceNo(o), startedAt: o.startedAt, convId: o.convId, score: 0, hits: [] };
      m.score += -l.rank + has(l.text) + meaning(l.id) * 3;
      if (m.hits.length < 6) m.hits.push({ kind: 'line', id: l.id, at: l.at, who: l.name, text: l.text, occurrenceId: o.id, convId: o.convId });
      byOcc.set(o.id, m);
      person(l.guest ? null : l.user_id, l.name, !!l.guest, 'Spoke about it');
    }
    // meetings named after it
    const titled = this.db.prepare(`SELECT id FROM meet_occurrences WHERE ${terms.map(() => 'title LIKE ?').join(' OR ')} ORDER BY started_at DESC LIMIT 100`).all(...terms.map((t) => `%${t}%`)) as Array<{ id: string }>;
    for (const r of titled) {
      const o = this.d.occurrence(r.id);
      if (!o || !mayOcc(o.id) || has(o.title) < need) continue;
      const m = byOcc.get(o.id) ?? { occurrenceId: o.id, title: o.title, no: occurrenceNo(o), startedAt: o.startedAt, convId: o.convId, score: 0, hits: [] };
      m.score += 5;
      byOcc.set(o.id, m);
    }
    const meetings = [...byOcc.values()].sort((a, b) => b.score - a.score).slice(0, 30);

    // ---- thread messages
    const msgs = this.db.prepare(`SELECT m.id, m.conv_id, m.author_id, m.body, m.created_at FROM messages_fts f JOIN messages m ON m.id = f.message_id
      WHERE messages_fts MATCH ? AND m.deleted = 0 ORDER BY bm25(messages_fts) LIMIT 400`).all(match) as Array<{ id: string; conv_id: string; author_id: string; body: string; created_at: number }>;
    const messages: GraphSnippet[] = [];
    for (const m of msgs) {
      if (messages.length >= 40 || isSealed(m.body) || has(m.body) < need || !this.d.isMember(m.conv_id, me.id)) continue;
      const u = this.d.userById(m.author_id);
      if (u?.role === 'bot') continue;
      messages.push({ kind: 'message', id: m.id, at: m.created_at, who: u?.displayName ?? 'Someone', text: m.body.slice(0, 400), occurrenceId: null, convId: m.conv_id });
      if (u) person(u.id, u.displayName, false, 'Wrote about it');
    }

    // ---- decisions on it
    const all = this.d.decisions(me);
    const df = new Map<string, number>();
    for (const r of all) for (const w of new Set(subjectWords(r.statement))) df.set(w, (df.get(w) ?? 0) + 1);
    const decisions = all.map((r) => ({ r, s: Math.max(subjectScore(q, `${r.statement} ${r.meetingTitle} ${r.documents.map((x) => x.name).join(' ')}`, df, all.length), has(`${r.statement} ${r.ref}`) >= need ? 0.3 : 0) }))
      .map((x) => ({ ...x, s: Math.max(x.s, (near?.decisions.get(x.r.id) ?? 0) >= NEAR ? (near!.decisions.get(x.r.id)! - 0.3) : 0) }))
      .filter((x) => x.s >= 0.2 || q.toUpperCase().includes(x.r.ref)).sort((a, b) => b.s - a.s).slice(0, 40).map((x) => x.r);
    for (const r of decisions) {
      if (r.proposedBy) person(r.proposedBy.id, r.proposedBy.name, !r.proposedBy.id, 'Proposed a decision');
      if (r.approvedBy) person(r.approvedBy.id, r.approvedBy.name, !r.approvedBy.id, 'Approved a decision');
    }

    // ---- action points on it (in threads the asker belongs to)
    const apRows = this.db.prepare(`SELECT a.*, m.body FROM action_points a JOIN messages m ON m.id = a.message_id WHERE m.deleted = 0 AND (${terms.map(() => 'a.text LIKE ?').join(' OR ')}) ORDER BY a.created_at DESC LIMIT 300`)
      .all(...terms.map((t) => `%${t}%`)) as Array<{ id: string; conv_id: string; occ_id: string | null; n: number; text: string; owner_id: string | null; owner_name: string | null; due: string | null; status: GraphAction['status']; message_id: string; created_at: number; done_at: number | null }>;
    const now = today();
    const actions: GraphAction[] = [];
    for (const a of apRows) {
      if (actions.length >= 40 || has(a.text) < need || !this.d.isMember(a.conv_id, me.id)) continue;
      const moved = (this.db.prepare(`SELECT COUNT(*) AS n FROM ap_history WHERE ap_id = ? AND kind = 'changed' AND fields LIKE '%"field":"due"%'`).get(a.id) as { n: number }).n;
      const owner = a.owner_id ? this.d.userById(a.owner_id)?.displayName ?? null : a.owner_name;
      actions.push({ id: a.id, ref: `AP-${String(a.n).padStart(2, '0')}`, text: a.text, ownerName: owner, due: a.due, status: a.status, overdue: a.status === 'open' && !!a.due && a.due < now, dueMoved: moved, convId: a.conv_id, messageId: a.message_id, occurrenceId: a.occ_id, createdAt: a.created_at, doneAt: a.done_at });
      if (owner) person(a.owner_id, owner, !a.owner_id, 'Owns an action point');
    }

    // ---- documents
    const docs: GraphDocument[] = [];
    const fileRows = this.db.prepare(`SELECT f.id, f.name, mf.message_id, mf.conv_id, m.created_at, m.author_id FROM files f JOIN message_files mf ON mf.file_id = f.id JOIN messages m ON m.id = mf.message_id
      WHERE m.deleted = 0 AND (${terms.map(() => 'f.name LIKE ?').join(' OR ')}) ORDER BY m.created_at DESC LIMIT 200`).all(...terms.map((t) => `%${t}%`)) as Array<{ id: string; name: string; message_id: string; conv_id: string; created_at: number; author_id: string }>;
    for (const f of fileRows) {
      if (docs.length >= 30 || !this.d.isMember(f.conv_id, me.id) || docs.some((x) => x.fileId === f.id)) continue;
      docs.push({ fileId: f.id, name: f.name, at: f.created_at, who: this.d.userById(f.author_id)?.displayName ?? 'Someone', convId: f.conv_id, messageId: f.message_id, via: 'shared' });
    }
    for (const r of decisions) for (const x of r.documents) if (!docs.some((y) => (x.id && y.fileId === x.id) || y.name === x.name)) docs.push({ fileId: x.id ?? null, name: x.name, at: r.decidedAt, who: r.ref, convId: r.convId, messageId: null, via: 'decision' });

    // ---- time, slips, what is open, the latest, contradictions
    const timeline: GraphEvent[] = [
      ...meetings.map((m) => ({ at: m.startedAt, kind: 'meeting' as const, text: m.title, ref: m.no, id: m.occurrenceId, occurrenceId: m.occurrenceId, convId: m.convId })),
      ...decisions.map((r) => ({ at: r.decidedAt, kind: 'decision' as const, text: r.statement, ref: r.ref, id: r.id, occurrenceId: r.occurrenceId, convId: r.convId })),
      ...actions.map((a) => ({ at: a.createdAt, kind: 'action' as const, text: `${a.text}${a.ownerName ? ` · ${a.ownerName}` : ''}`, ref: a.ref, id: a.id, occurrenceId: a.occurrenceId, convId: a.convId })),
      ...actions.filter((a) => a.doneAt).map((a) => ({ at: a.doneAt!, kind: 'done' as const, text: a.text, ref: a.ref, id: a.id, occurrenceId: a.occurrenceId, convId: a.convId })),
      ...docs.filter((x) => x.via === 'shared').map((x) => ({ at: x.at, kind: 'document' as const, text: x.name, ref: null, id: x.fileId ?? x.name, convId: x.convId })),
      ...messages.slice(0, 15).map((m) => ({ at: m.at, kind: 'message' as const, text: `${m.who}: ${m.text.slice(0, 140)}`, ref: null, id: m.id, convId: m.convId })),
    ].sort((a, b) => a.at - b.at);
    const delays = [
      ...actions.filter((a) => a.overdue).map((a) => ({ text: `${a.ref} ${a.text} was due ${a.due}${a.ownerName ? ` (${a.ownerName})` : ''}`, ref: a.ref, id: a.id })),
      ...actions.filter((a) => a.dueMoved > 0).map((a) => ({ text: `${a.ref} ${a.text}: its date moved ${a.dueMoved === 1 ? 'once' : `${a.dueMoved} times`}`, ref: a.ref, id: a.id })),
    ];
    const unresolved: Dossier['unresolved'] = [
      ...actions.filter((a) => a.status === 'open').map((a) => ({ text: `${a.text}${a.ownerName ? ` · ${a.ownerName}` : ''}${a.due ? ` · due ${a.due}` : ''}`, kind: 'action' as const, ref: a.ref, occurrenceId: a.occurrenceId })),
      ...decisions.filter((r) => r.status === 'deferred').map((r) => ({ text: r.statement, kind: 'decision' as const, ref: r.ref, occurrenceId: r.occurrenceId })),
    ];
    for (const m of meetings.slice(0, 6)) for (const qn of this.d.minutes(m.occurrenceId)?.questions ?? []) if (has(qn.text) >= 1) unresolved.push({ text: qn.text, kind: 'question', ref: m.no, occurrenceId: m.occurrenceId });
    const standing = decisions.filter((r) => r.status === 'approved');
    const latestEvent = [...timeline].reverse().find((e) => e.kind !== 'message');
    const latestDecision = [...standing].sort((a, b) => b.decidedAt - a.decidedAt)[0];
    const latest = latestDecision
      ? { at: latestDecision.decidedAt, text: `${latestDecision.ref}: ${latestDecision.statement} (${latestDecision.implementation.replace('-', ' ')})${latestEvent && latestEvent.at > latestDecision.decidedAt ? `. Since then: ${latestEvent.ref ? `${latestEvent.ref} ` : ''}${latestEvent.text}` : ''}` }
      : latestEvent ? { at: latestEvent.at, text: `${latestEvent.ref ? `${latestEvent.ref} ` : ''}${latestEvent.text}` } : null;
    const conflicts: Dossier['conflicts'] = [];
    for (const r of decisions) for (const l of r.links) if (l.kind === 'conflicts' && r.id < l.id) conflicts.push({ a: { id: r.id, ref: r.ref, statement: r.statement }, b: { id: l.id, ref: l.ref, statement: l.statement }, why: 'linked' });
    for (let i = 0; i < standing.length; i++) for (let j = i + 1; j < standing.length; j++) {
      const a = standing[i], b = standing[j];
      if (a.links.some((l) => l.id === b.id) || subjectScore(a.statement, b.statement, df, all.length) < 0.45) continue;
      conflicts.push({ a: { id: a.id, ref: a.ref, statement: a.statement }, b: { id: b.id, ref: b.ref, statement: b.statement }, why: 'same subject, both standing' });
    }
    return {
      q, meetings, people: [...people.values()].sort((a, b) => b.count - a.count).slice(0, 30), decisions, actions, documents: docs, messages, timeline: timeline.slice(-200), delays, unresolved: unresolved.slice(0, 40), latest, conflicts: conflicts.slice(0, 10),
      canAnswer: this.d.aiOn() && !!this.d.llm?.available() && (meetings.length + decisions.length + actions.length + messages.length) > 0,
    };
  }

  /** A written answer from the office model, only from what the dossier found; every point must cite snippets that support it. */
  async answer(me: PublicUser, q: unknown): Promise<GraphAnswer> {
    const d = await this.askNear(me, q);
    if (!d.canAnswer || !this.d.llm) throw new Error('The office model is off or not ready, or nothing was found to answer from.');
    const sources: GraphSnippet[] = [
      ...d.decisions.slice(0, 8).map((r) => ({ kind: 'line' as const, id: r.id, at: r.decidedAt, who: r.ref, text: `${r.ref} (${r.status}, ${r.implementation}): ${r.statement}. Proposed by ${r.proposedBy?.name ?? '—'}, approved by ${r.approvedBy?.name ?? '—'}.`, occurrenceId: r.occurrenceId, convId: r.convId })),
      ...d.actions.slice(0, 8).map((a) => ({ kind: 'message' as const, id: a.messageId, at: a.createdAt, who: a.ref, text: `${a.ref}: ${a.text}; owner ${a.ownerName ?? 'none'}; due ${a.due ?? 'none'}; ${a.status}${a.overdue ? ', overdue' : ''}.`, occurrenceId: a.occurrenceId, convId: a.convId })),
      ...d.meetings.slice(0, 6).flatMap((m) => m.hits.slice(0, 3)),
      ...d.messages.slice(0, 6),
    ].slice(0, 30);
    const numbered = sources.map((s, i) => `[${i + 1}] ${new Date(s.at).toISOString().slice(0, 10)} ${s.who}: ${s.text}`).join('\n');
    const out = await this.d.llm.json<{ answer: string; points: Array<{ text: string; cites: number[] }> }>([
      { role: 'system', content: 'You answer an engineering office\'s question from numbered sources only. Never add facts that are not in them. Every point cites the numbers of the sources that say it. If the sources do not answer, say so.' },
      { role: 'user', content: `Question: ${d.q}\nSources:\n${numbered}` },
    ], { type: 'object', properties: { answer: { type: 'string' }, points: { type: 'array', maxItems: 8, items: { type: 'object', properties: { text: { type: 'string' }, cites: { type: 'array', items: { type: 'integer' }, minItems: 1 } }, required: ['text', 'cites'], additionalProperties: false } } }, required: ['answer', 'points'], additionalProperties: false }, { maxTokens: 900 });
    // a point stands only when the sources it cites carry its words
    let dropped = 0;
    const points = (out.points ?? []).filter((p) => {
      const cited = p.cites.filter((n) => n >= 1 && n <= sources.length).map((n) => sources[n - 1].text).join(' ');
      const want = subjectWords(p.text);
      const have = new Set(subjectWords(cited));
      const ok = cited.length > 0 && want.filter((w) => have.has(w)).length >= Math.min(3, Math.max(1, Math.ceil(want.length * 0.4)));
      if (!ok) dropped++;
      return ok;
    });
    return { text: out.answer, points, sources, model: this.d.model(), dropped };
  }
}
