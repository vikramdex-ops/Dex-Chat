// AI minutes on the hub: when a meeting written down ends, the office's language model (llm.ts)
// writes its minutes from the numbered transcript and meeting chat, part by part for a long one,
// and every point is checked against the lines it cites (core/ai-minutes.ts) before it is kept.
// The decisions in them become Decision DNA drafts. Without the model (off, not downloaded, or it
// failed) the rule-written minutes stand and their decisions become the drafts instead.
import type { DatabaseSync } from 'node:sqlite';
import { AI_MERGE_SCHEMA, AI_MINUTES_SCHEMA, AI_MINUTES_SYSTEM, aiMergePrompt, aiMinutesPrompt, checkAiDraft, chunkLines, labelDecisionPeople } from '@dex/core';
import type { AiDraft, AiLine, MeetOccurrence, Minutes, NibPerson, PublicUser } from '@dex/core';
import type { Llm } from './llm.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meet_ai_minutes (
  occ_id TEXT PRIMARY KEY, state TEXT NOT NULL, model TEXT, json TEXT, error TEXT, queued_at INTEGER NOT NULL, started_at INTEGER, done_at INTEGER, lines INTEGER
);
`;

export type AiState = 'queued' | 'running' | 'done' | 'failed' | 'off';

export interface MeetAiDeps {
  db: DatabaseSync;
  llm: Llm;
  /** The office allows the model to write minutes, and which model. */
  enabled(): boolean;
  modelId(): string;
  occurrence(id: string): MeetOccurrence | null;
  /** The lines to write from (speech and typed chat), in order, with ids for evidence. */
  lines(occId: string): Array<AiLine & { id: string }>;
  people(occId: string): NibPerson[];
  /** Who spoke how much, and the rule-written minutes (the fallback). */
  ruleMinutes(occId: string): Minutes;
  /** Minutes are ready: make decision drafts, tell the thread. */
  written(occ: MeetOccurrence, m: Minutes, lines: Array<AiLine & { id: string }>, source: 'ai' | 'speech'): Promise<void>;
  /** The model started on an occurrence's minutes, finished them, or failed (the thread's people are told). */
  tell?(occ: MeetOccurrence, state: 'running' | 'done' | 'failed', error: string | null): void;
  log(level: 'info' | 'warn', msg: string, extra?: Record<string, unknown>): void;
  now?(): number;
}

const localDate = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export class MeetAi {
  private readonly d: MeetAiDeps;
  private running: Promise<void> = Promise.resolve();

  constructor(d: MeetAiDeps) {
    this.d = d;
    d.db.exec(SCHEMA);
    // jobs left from before a restart run again
    for (const r of d.db.prepare(`SELECT occ_id FROM meet_ai_minutes WHERE state IN ('queued', 'running')`).all() as Array<{ occ_id: string }>) this.queue(r.occ_id);
  }

  private now(): number { return this.d.now?.() ?? Date.now(); }

  /** A job was queued, started or finished (hub.ts tells the administrators' screens). */
  onChange?: () => void;
  private changed(): void { try { this.onChange?.(); } catch { /* listeners only */ } }

  /** The latest job, for Control room: proof the model is in use, or why it is not. */
  last(): { title: string; state: AiState; at: number; error: string | null; lines: number | null } | null {
    const r = this.d.db.prepare(`SELECT occ_id, state, error, lines, COALESCE(done_at, started_at, queued_at) AS at FROM meet_ai_minutes WHERE lines > 0 OR state IN ('queued', 'running') ORDER BY queued_at DESC LIMIT 1`).get() as { occ_id: string; state: AiState; error: string | null; lines: number | null; at: number } | undefined;
    return r ? { title: this.d.occurrence(r.occ_id)?.title ?? 'A meeting', state: r.state, at: r.at, error: r.error, lines: r.lines } : null;
  }

  state(occId: string): { state: AiState; model: string | null; error: string | null } {
    const r = this.d.db.prepare('SELECT state, model, error FROM meet_ai_minutes WHERE occ_id = ?').get(occId) as { state: AiState; model: string | null; error: string | null } | undefined;
    // no job: the meeting ended before minutes were written this way, so the rule-written ones stand (the organiser may ask the model)
    return r ?? { state: 'off', model: null, error: null };
  }

  /** The AI minutes, when written (those already written stand while they are being written again). */
  minutes(occId: string): Minutes | null {
    const r = this.d.db.prepare(`SELECT json FROM meet_ai_minutes WHERE occ_id = ? AND json IS NOT NULL AND state IN ('done', 'queued', 'running')`).get(occId) as { json: string } | undefined;
    if (!r) return null;
    try { return JSON.parse(r.json) as Minutes; } catch { return null; }
  }

  /** A meeting ended (or its organiser asked again): write its minutes. `fresh`: lines were deleted, so minutes written from them are not kept. */
  queue(occId: string, fresh = false): void {
    const t = this.now();
    this.d.db.prepare(`INSERT INTO meet_ai_minutes (occ_id, state, queued_at) VALUES (?, 'queued', ?) ON CONFLICT(occ_id) DO UPDATE SET state = 'queued', error = NULL, queued_at = excluded.queued_at`).run(occId, t);
    if (fresh) this.d.db.prepare('UPDATE meet_ai_minutes SET json = NULL WHERE occ_id = ?').run(occId);
    this.changed();
    this.running = this.running.then(() => this.run(occId)).catch((err: Error) => this.d.log('warn', 'AI minutes failed', { error: err.message })).finally(() => this.changed());
  }

  private async run(occId: string): Promise<void> {
    const occ = this.d.occurrence(occId);
    if (!occ) return;
    const lines = this.d.lines(occId);
    const rules = this.d.ruleMinutes(occId);
    const fallback = async (why: string) => {
      // written again and it failed: the model's earlier minutes (and the drafts from them) stand
      const kept = this.d.db.prepare('SELECT 1 AS x FROM meet_ai_minutes WHERE occ_id = ? AND json IS NOT NULL').get(occId);
      if (kept) { this.d.db.prepare(`UPDATE meet_ai_minutes SET state = 'done', error = ?, done_at = ? WHERE occ_id = ?`).run(why === 'off' ? null : why, this.now(), occId); return; }
      this.d.db.prepare(`UPDATE meet_ai_minutes SET state = ?, error = ?, done_at = ? WHERE occ_id = ?`).run(why === 'off' ? 'off' : 'failed', why === 'off' ? null : why, this.now(), occId);
      await this.d.written(occ, rules, lines, 'speech');
    };
    if (!lines.length) {
      this.d.db.prepare(`UPDATE meet_ai_minutes SET state = 'off', done_at = ? WHERE occ_id = ?`).run(this.now(), occId);
      // nothing was said aloud: the follow-up still looks at the register and the agenda
      await this.d.written(occ, rules, lines, 'speech');
      return;
    }
    if (!this.d.enabled() || !this.d.llm.available()) { await fallback('off'); return; }
    this.d.db.prepare(`UPDATE meet_ai_minutes SET state = 'running', started_at = ?, model = ?, lines = ? WHERE occ_id = ?`).run(this.now(), this.d.modelId(), lines.length, occId);
    this.changed();
    const tell = (state: 'running' | 'done' | 'failed', error: string | null = null) => { try { this.d.tell?.(occ, state, error); } catch { /* a notice only */ } };
    tell('running');
    try {
      const people = this.d.people(occId);
      // a guest is listed with the position they gave ("Asha Rao (Piping Lead, guest)"); a speaker listed so is not listed again by name alone
      const listed = new Set(people.map((p) => p.name));
      const names = [...new Set([...people.map((p) => p.label ?? p.name), ...lines.map((l) => l.speaker).filter((n) => !listed.has(n))])];
      const parts = chunkLines(lines);
      const drafts: AiDraft[] = [];
      for (let i = 0; i < parts.length; i++) {
        drafts.push(await this.d.llm.json<AiDraft>([
          { role: 'system', content: AI_MINUTES_SYSTEM },
          { role: 'user', content: aiMinutesPrompt(occ.title, names, parts[i], { n: i + 1, of: parts.length }) },
        ], AI_MINUTES_SCHEMA as unknown as Record<string, unknown>, { maxTokens: 1800 }));
      }
      // a long meeting: one opening line and summary for the whole
      if (drafts.length > 1) {
        const merged = await this.d.llm.json<{ overview: string; summary: AiDraft['summary'] }>([
          { role: 'system', content: AI_MINUTES_SYSTEM }, { role: 'user', content: aiMergePrompt(occ.title, drafts) },
        ], AI_MERGE_SCHEMA as unknown as Record<string, unknown>, { maxTokens: 900 });
        drafts.unshift({ overview: merged.overview, summary: merged.summary, topics: [], decisions: [], actions: [], open_questions: [] });
        for (const d of drafts.slice(1)) { d.overview = ''; d.summary = []; }
      }
      const m = labelDecisionPeople(checkAiDraft(drafts, { lines, people, today: localDate(occ.startedAt) }, { model: this.d.modelId(), at: this.now(), speakers: rules.speakers }), people);
      if (m.empty) { await fallback('The model found nothing it could support from the transcript.'); tell('failed', 'The model found nothing it could support from the transcript.'); return; }
      this.d.db.prepare(`UPDATE meet_ai_minutes SET state = 'done', json = ?, done_at = ?, error = NULL WHERE occ_id = ?`).run(JSON.stringify(m), this.now(), occId);
      this.d.log('info', 'AI minutes written', { occ: occId, parts: parts.length, kept: m.ai?.checked, dropped: m.ai?.dropped });
      // the minutes are written and kept; trouble making drafts from them must not throw them away
      try { await this.d.written(occ, m, lines, 'ai'); } catch (err) { this.d.log('warn', 'decision drafts not made from the minutes', { occ: occId, error: (err as Error).message.slice(0, 300) }); }
      tell('done');
    } catch (err) {
      tell('failed', (err as Error).message.slice(0, 300));
      this.d.log('warn', 'AI minutes not written; the rule-written minutes stand', { occ: occId, error: (err as Error).message.slice(0, 300) });
      await fallback((err as Error).message.slice(0, 300));
    }
  }

  /** The organiser (or an administrator) asks for them to be written again. */
  redo(me: PublicUser, occId: string): { state: AiState } {
    const occ = this.d.occurrence(occId);
    if (!occ) throw new Error('No recap for that meeting.');
    if (occ.hostId !== me.id && me.role !== 'owner' && me.role !== 'admin' && occ.noteTakerId !== me.id) throw new Error('The organiser or the note-taker asks for the minutes again.');
    if (!this.d.enabled() || !this.d.llm.available()) throw new Error('The office language model is off or not downloaded (Control room ▸ Policies ▸ Rooms).');
    this.queue(occId);
    return { state: 'queued' };
  }
}
