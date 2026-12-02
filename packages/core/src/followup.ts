// Follow-up meetings: after a meeting, whether another is needed (questions nobody answered,
// decisions left open, action points still open, agenda items not reached), when (the series'
// own next meeting if one is coming; else the first time everyone needed is free in working
// hours, after the earliest open action point falls due), who (the organiser, the owners of open
// points, whoever raised what is still open, guests among them), and its agenda. The organiser
// creates it with one click; nothing is booked without them. See docs/MEETINGS.md, "Follow-up meetings".
import type { ActionPoint, AgendaItem, RecapPerson } from './meet-threads.ts';
import type { Minutes } from './minutes.ts';

export type UnresolvedKind = 'question' | 'decision' | 'action' | 'agenda';
export interface Unresolved { kind: UnresolvedKind; text: string; at: number | null; by: string | null; ref: string | null }
export interface FollowUpPerson { userId: string | null; name: string; guest: boolean; why: string[] }
export interface FollowUp {
  occurrenceId: string;
  needed: boolean;
  /** "3 questions nobody answered", "2 action points still open"… */
  reasons: string[];
  unresolved: Unresolved[];
  title: string;
  /** 'next': the series' own next meeting takes it up (its agenda is prepared); 'new': a new meeting. */
  mode: 'next' | 'new';
  startAt: number;
  endAt: number;
  /** Everyone needed is free then (false: the earliest time found, with someone busy). */
  allFree: boolean;
  participants: FollowUpPerson[];
  agenda: Array<{ text: string; minutes: number }>;
  /** Open action points the follow-up carries (the register brings them forward by itself). */
  carried: string[];
  previous: { occurrenceId: string; title: string; startedAt: number };
  /** Already created: its Calendar event. */
  eventId?: string | null;
  state?: 'suggested' | 'created' | 'dismissed';
}

export interface FollowUpInput {
  occurrence: { id: string; title: string; hostId: string; startedAt: number; endedAt: number };
  minutes: Minutes | null;
  actions: ActionPoint[];
  agenda: AgendaItem[];
  attendance: RecapPerson[];
  /** The series' next meeting, if it has one. */
  nextSlot: { startAt: number; endAt: number } | null;
  /** Busy blocks of the people needed (id = user id). */
  busy: Array<{ id: string; startAt: number; endAt: number }>;
  workday: { start: string; end: string; isWorkday: (ymd: string) => boolean };
  now: number;
  nameOf: (userId: string) => string;
}

const MIN = 60_000;
const DAY = 86_400_000;
const ymd = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const hmOf = (s: string) => { const [h, m] = s.split(':').map(Number); return (h || 0) * 60 + (m || 0); };
const atMinute = (day: number, minute: number) => { const d = new Date(day); d.setHours(0, 0, 0, 0); return d.getTime() + minute * MIN; };
const apRef = (n: number) => `AP-${String(Math.max(1, n)).padStart(2, '0')}`;

export function planFollowUp(x: FollowUpInput): FollowUp {
  const o = x.occurrence;
  const unresolved: Unresolved[] = [];
  const m = x.minutes;
  for (const q of m?.questions ?? []) unresolved.push({ kind: 'question', text: q.text, at: q.at, by: q.by, ref: null });
  for (const d of m?.decisions ?? []) if (d.status === 'deferred') unresolved.push({ kind: 'decision', text: d.text, at: d.at, by: d.proposedBy ?? d.by, ref: null });
  const open = x.actions.filter((a) => a.status === 'open');
  for (const a of open) unresolved.push({ kind: 'action', text: a.text || '(encrypted)', at: null, by: a.ownerId ? x.nameOf(a.ownerId) : a.ownerName, ref: apRef(a.n) });
  for (const g of x.agenda) if (!g.doneAt) unresolved.push({ kind: 'agenda', text: g.text, at: null, by: null, ref: null });
  const count = (k: UnresolvedKind) => unresolved.filter((u) => u.kind === k).length;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const reasons = [
    count('question') && plural(count('question'), 'question nobody answered', 'questions nobody answered'),
    count('decision') && plural(count('decision'), 'decision left open', 'decisions left open'),
    count('action') && plural(count('action'), 'action point still open', 'action points still open'),
    count('agenda') && plural(count('agenda'), 'agenda item not reached', 'agenda items not reached'),
  ].filter((r): r is string => !!r);

  // who is needed, and why
  const people = new Map<string, FollowUpPerson>();
  const add = (userId: string | null, name: string, guest: boolean, why: string) => {
    const key = userId ?? `~${name.toLowerCase()}`;
    const p = people.get(key) ?? { userId, name, guest, why: [] };
    if (!p.why.includes(why)) p.why.push(why);
    people.set(key, p);
  };
  add(o.hostId, x.nameOf(o.hostId), false, 'Organiser');
  for (const a of open) {
    if (a.ownerId) add(a.ownerId, x.nameOf(a.ownerId), false, `Owns ${apRef(a.n)}`);
    else if (a.ownerName) add(null, a.ownerName, true, `Owns ${apRef(a.n)}`);
  }
  const byName = new Map(x.attendance.map((p) => [p.name.toLowerCase(), p]));
  for (const u of unresolved) {
    if (!u.by || u.kind === 'action') continue;
    const p = byName.get(u.by.toLowerCase()) ?? x.attendance.find((a) => a.name.toLowerCase().startsWith(u.by!.toLowerCase().split(/\s+/)[0]));
    if (p) add(p.guest ? null : p.userId, p.name, p.guest, u.kind === 'question' ? 'Raised an open question' : 'Proposed a decision left open');
  }
  const participants = [...people.values()];

  // how long: the open items' time, within half an hour and an hour
  const agenda: FollowUp['agenda'] = [];
  if (count('action')) agenda.push({ text: `Open action points: ${open.slice(0, 6).map((a) => apRef(a.n)).join(', ')}${open.length > 6 ? ` and ${open.length - 6} more` : ''}`, minutes: Math.min(20, 5 + 2 * open.length) });
  for (const u of unresolved.filter((v) => v.kind === 'decision')) agenda.push({ text: `Decide: ${u.text.replace(/\.$/, '')}`, minutes: 10 });
  for (const u of unresolved.filter((v) => v.kind === 'question')) agenda.push({ text: `Answer: ${u.text.replace(/^\S+ asked (?:whether |if )?/, '').replace(/^: /, '').replace(/^"|"\.?$/g, '').replace(/\.$/, '')}`, minutes: 5 });
  for (const u of unresolved.filter((v) => v.kind === 'agenda')) agenda.push({ text: u.text, minutes: 10 });
  const total = agenda.reduce((s, a) => s + a.minutes, 0);
  const length = Math.min(60, Math.max(30, Math.ceil(total / 15) * 15));

  // when: the series' next meeting, if it comes within three weeks
  const base = { mode: 'new' as FollowUp['mode'], startAt: 0, endAt: 0, allFree: true };
  if (x.nextSlot && x.nextSlot.startAt > x.now && x.nextSlot.startAt - x.now < 21 * DAY) {
    base.mode = 'next'; base.startAt = x.nextSlot.startAt; base.endAt = x.nextSlot.endAt;
  } else {
    // after the earliest open point falls due, else a week after the meeting; at least tomorrow
    const dues = open.map((a) => a.due).filter((d): d is string => !!d).sort();
    let from = dues.length ? new Date(`${dues[0]}T00:00:00`).getTime() + DAY : o.endedAt + 7 * DAY;
    from = Math.max(from, atMinute(x.now + DAY, 0));
    const startMin = hmOf(x.workday.start), endMin = hmOf(x.workday.end);
    // the meeting's own time of day first, then the rest of the working day
    const own = new Date(o.startedAt); const ownMin = Math.max(startMin, Math.min(endMin - length, own.getHours() * 60 + Math.round(own.getMinutes() / 30) * 30));
    const ids = participants.map((p) => p.userId).filter((id): id is string => !!id);
    const free = (s: number, e: number) => !x.busy.some((b) => ids.includes(b.id) && b.startAt < e && b.endAt > s);
    let found: number | null = null, fallback: number | null = null;
    for (let d = 0; d < 21 && found === null; d++) {
      const day = from + d * DAY;
      if (!x.workday.isWorkday(ymd(day))) continue;
      const tries = [ownMin, ...Array.from({ length: Math.max(0, Math.floor((endMin - length - startMin) / 30) + 1) }, (_, i) => startMin + i * 30).filter((t) => t !== ownMin)];
      for (const t of tries) {
        if (t + length > endMin) continue;
        const s = atMinute(day, t);
        fallback ??= s;
        if (free(s, s + length * MIN)) { found = s; break; }
      }
    }
    base.startAt = found ?? fallback ?? atMinute(from, ownMin);
    base.endAt = base.startAt + length * MIN;
    base.allFree = found !== null;
  }
  return {
    occurrenceId: o.id, needed: unresolved.length > 0, reasons, unresolved,
    title: /^follow-up/i.test(o.title) ? o.title : `Follow-up: ${o.title}`,
    ...base, participants, agenda, carried: open.map((a) => a.id),
    previous: { occurrenceId: o.id, title: o.title, startedAt: o.startedAt },
  };
}

declare module './protocol.ts' {
  interface Ops {
    /** The follow-up an ended meeting needs (its organiser, co-hosts and administrators). */
    'meet.followup': { req: { occurrenceId: string }; res: FollowUp };
    /** Create it: a Calendar event in the same thread (or the agenda on the series' next meeting), with its agenda. */
    'meet.followup.create': { req: { occurrenceId: string; title: string; startAt: number; endAt: number; attendees: string[]; agenda: Array<{ text: string; minutes: number }>; mode: 'next' | 'new' }; res: { eventId: string | null; convId: string } };
    'meet.followup.dismiss': { req: { occurrenceId: string }; res: { ok: true } };
  }
  interface Events {
    /** To the organiser when a meeting's minutes are written and a follow-up looks needed. */
    'meet.followup': FollowUp;
  }
}
