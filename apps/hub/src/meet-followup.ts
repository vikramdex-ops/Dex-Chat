// Follow-up meetings on the hub (core/followup.ts plans them): when a meeting's minutes are
// written, the hub works out whether a follow-up is needed and tells its organiser; the
// organiser (or a co-host, or an administrator) creates it with one click: a Calendar event in
// the same thread with its agenda, or, for a series, the agenda of its next meeting.
import type { DatabaseSync } from 'node:sqlite';
import { planFollowUp } from '@dex/core';
import type { EventName, ActionPoint, AgendaItem, CalEvent, FollowUp, MeetOccurrence, Minutes, PublicUser, RecapPerson } from '@dex/core';

export class FollowUpError extends Error {}

export interface FollowUpDeps {
  db: DatabaseSync;
  occurrence(id: string): MeetOccurrence | null;
  userById(id: string): PublicUser | null;
  /** The minutes now (the model's, else the rules'). */
  minutes(occId: string): Minutes | null;
  /** The occurrence's register (with what it carried), agenda and attendance, read as `me`. */
  recap(me: PublicUser, occId: string): { actions: ActionPoint[]; agenda: AgendaItem[]; attendance: RecapPerson[] };
  /** The series' next meeting, if any. */
  nextSlot(me: PublicUser, occ: MeetOccurrence): { startAt: number; endAt: number } | null;
  busy(me: PublicUser, userIds: string[], from: number, to: number): Array<{ id: string; startAt: number; endAt: number }>;
  workday(): { start: string; end: string; isWorkday: (ymd: string) => boolean };
  createEvent(me: PublicUser, input: { title: string; description: string; startAt: number; endAt: number; attendees: string[]; convId: string; online: true }): CalEvent;
  setAgenda(me: PublicUser, convId: string, items: Array<{ text: string; minutes: number | null }>): void;
  coHost(occ: MeetOccurrence, userId: string): boolean;
  deliver(userIds: string[], name: EventName, data: unknown): void;
  audit(actor: string | null, action: string, target: string | null, meta?: Record<string, unknown>): void;
  now?(): number;
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS meet_followups (occ_id TEXT PRIMARY KEY, state TEXT NOT NULL, event_id TEXT, at INTEGER NOT NULL, by_id TEXT);`;
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const day = (t: number) => new Date(t).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

export class FollowUps {
  private readonly d: FollowUpDeps;

  constructor(d: FollowUpDeps) {
    this.d = d;
    d.db.exec(SCHEMA);
  }

  private now(): number { return this.d.now?.() ?? Date.now(); }

  private may(me: PublicUser, occ: MeetOccurrence): boolean {
    return occ.hostId === me.id || this.d.coHost(occ, me.id) || me.role === 'owner' || me.role === 'admin';
  }

  private row(occId: string): { state: FollowUp['state']; event_id: string | null } | undefined {
    return this.d.db.prepare('SELECT state, event_id FROM meet_followups WHERE occ_id = ?').get(occId) as { state: FollowUp['state']; event_id: string | null } | undefined;
  }

  /** The plan for an ended occurrence, as its organiser sees it. */
  plan(me: PublicUser, occId: unknown): FollowUp {
    const occ = typeof occId === 'string' ? this.d.occurrence(occId) : null;
    if (!occ) throw new FollowUpError('No such meeting.');
    if (!this.may(me, occ)) throw new FollowUpError('The meeting\'s organiser plans its follow-up.');
    return this.compute(me, occ);
  }

  private compute(me: PublicUser, occ: MeetOccurrence): FollowUp {
    const r = this.d.recap(me, occ.id);
    const now = this.now();
    const minutes = this.d.minutes(occ.id);
    // a first pass names the people; their calendars decide the time
    const first = planFollowUp({ occurrence: { id: occ.id, title: occ.title, hostId: occ.hostId, startedAt: occ.startedAt, endedAt: occ.endedAt ?? now }, minutes, actions: r.actions, agenda: r.agenda, attendance: r.attendance, nextSlot: this.d.nextSlot(me, occ), busy: [], workday: this.d.workday(), now, nameOf: (id) => this.d.userById(id)?.displayName ?? 'Someone' });
    const ids = first.participants.map((p) => p.userId).filter((id): id is string => !!id);
    const busy = first.mode === 'new' && ids.length ? this.d.busy(me, ids, now, now + 30 * 86_400_000) : [];
    const plan = busy.length ? planFollowUp({ occurrence: { id: occ.id, title: occ.title, hostId: occ.hostId, startedAt: occ.startedAt, endedAt: occ.endedAt ?? now }, minutes, actions: r.actions, agenda: r.agenda, attendance: r.attendance, nextSlot: this.d.nextSlot(me, occ), busy, workday: this.d.workday(), now, nameOf: (id) => this.d.userById(id)?.displayName ?? 'Someone' }) : first;
    const row = this.row(occ.id);
    return { ...plan, state: row?.state ?? undefined, eventId: row?.event_id ?? null };
  }

  /** The minutes are written: if a follow-up looks needed, its organiser hears so (once). */
  written(occId: string): void {
    const occ = this.d.occurrence(occId);
    if (!occ || occ.state !== 'ended' || this.row(occId)) return;
    const host = this.d.userById(occ.hostId);
    if (!host) return;
    let plan: FollowUp;
    try { plan = this.compute(host, occ); } catch { return; }
    if (!plan.needed) return;
    this.d.db.prepare(`INSERT OR IGNORE INTO meet_followups (occ_id, state, at) VALUES (?, 'suggested', ?)`).run(occId, this.now());
    this.d.deliver([host.id], 'meet.followup', { ...plan, state: 'suggested' });
  }

  create(me: PublicUser, d: Record<string, unknown>): { eventId: string | null; convId: string } {
    const occ = typeof d.occurrenceId === 'string' ? this.d.occurrence(d.occurrenceId) : null;
    if (!occ) throw new FollowUpError('No such meeting.');
    if (!this.may(me, occ)) throw new FollowUpError('The meeting\'s organiser creates its follow-up.');
    const agenda = (Array.isArray(d.agenda) ? d.agenda : []).slice(0, 30).map((a) => ({ text: clean((a as { text?: unknown }).text, 140), minutes: Number.isFinite((a as { minutes?: unknown }).minutes) ? Math.max(1, Math.min(240, Math.round((a as { minutes: number }).minutes))) : null })).filter((a) => a.text);
    let eventId: string | null = null;
    if (d.mode !== 'next') {
      const startAt = Number(d.startAt), endAt = Number(d.endAt);
      if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= startAt || startAt < this.now() - 60_000) throw new FollowUpError('Choose a time from now on.');
      const attendees = [...new Set((Array.isArray(d.attendees) ? d.attendees : []).map(String).filter((id) => id !== me.id && this.d.userById(id)))];
      const description = [
        `Follow-up of ${occ.title} (${day(occ.startedAt)}). The previous minutes are in this meeting's thread (its recap).`,
        agenda.length ? `Agenda:\n${agenda.map((a, i) => `${i + 1}. ${a.text}${a.minutes ? ` (${a.minutes} min)` : ''}`).join('\n')}` : '',
      ].filter(Boolean).join('\n\n');
      const ev = this.d.createEvent(me, { title: clean(d.title, 140) || `Follow-up: ${occ.title}`, description, startAt, endAt, attendees, convId: occ.convId, online: true });
      eventId = ev.id;
    }
    if (agenda.length) this.d.setAgenda(me, occ.convId, agenda);
    this.d.db.prepare(`INSERT INTO meet_followups (occ_id, state, event_id, at, by_id) VALUES (?, 'created', ?, ?, ?) ON CONFLICT(occ_id) DO UPDATE SET state = 'created', event_id = excluded.event_id, at = excluded.at, by_id = excluded.by_id`).run(occ.id, eventId, this.now(), me.id);
    this.d.audit(me.id, 'meeting.followUpCreated', occ.convId, { occurrence: occ.id, eventId, mode: d.mode === 'next' ? 'next' : 'new' });
    return { eventId, convId: occ.convId };
  }

  dismiss(me: PublicUser, occId: unknown): { ok: true } {
    const occ = typeof occId === 'string' ? this.d.occurrence(occId) : null;
    if (!occ || !this.may(me, occ)) throw new FollowUpError('The meeting\'s organiser decides about its follow-up.');
    this.d.db.prepare(`INSERT INTO meet_followups (occ_id, state, at, by_id) VALUES (?, 'dismissed', ?, ?) ON CONFLICT(occ_id) DO UPDATE SET state = 'dismissed', at = excluded.at, by_id = excluded.by_id`).run(occ.id, this.now(), me.id);
    return { ok: true };
  }
}
