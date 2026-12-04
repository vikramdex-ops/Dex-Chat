// Waiting on (docs/WAITING.md): a person marks a message of their own as waiting for an answer.
// They see what they wait on; the people asked see what was asked of them. Nobody else sees
// either list. For end-to-end encrypted Direct messages the hub keeps message ids and people only,
// never text: each app shows the first line from its own copy.

/** One person a waiting message asks, as the asker's list shows them. */
export interface WaitingPerson {
  id: string;
  /** On leave today: the day they are back (from their leave note), else null. */
  back: string | null;
  /** No longer in the office. */
  left: boolean;
  /** They said it is not theirs to answer (Not mine). */
  notMine: boolean;
}

export interface WaitingItem {
  messageId: string;
  convId: string;
  /** The side-track it is in, when it is a side-track reply (a nudge goes in the same side-track). */
  parentId: string | null;
  askerId: string;
  /** Who was asked: the other person in a Direct, the people @mentioned elsewhere; empty in a Space with no mention. */
  asked: WaitingPerson[];
  createdAt: number;
  /** Working minutes since it was marked (the office's working days and hours). */
  ageMinutes: number;
  /** The first line, when the hub can read the message; null for an encrypted one (the app reads its own copy). */
  preview: string | null;
  /** A nudge went today; the next one may go on the next working day. */
  nudgedToday: boolean;
  /** Whether Nudge is offered now (not today already, and not everyone asked away or gone). */
  canNudge: boolean;
}

export interface WaitingLists {
  /** What I wait on, oldest first. */
  mine: WaitingItem[];
  /** What was asked of me, oldest first. */
  asked: WaitingItem[];
}

/** The line a nudge posts under the message (written by the asker's app, so encrypted Directs stay sealed). */
export const NUDGE_TEXT = 'Gentle nudge on this when you can.';
/** Reactions that answer a waiting message. */
export const ANSWER_EMOJI = new Set(['✔', '✔️', '✅', '☑️', '👍']);
/** Working minutes a Direct question may go unanswered before Nib offers to track it. */
export const SUGGEST_AFTER_MINUTES = 120;
/** Nib offers to track at most this many questions a day for a person. */
export const SUGGEST_PER_DAY = 2;

/** A question, as the app sees its own message: its last sentence ends with a question mark. */
export function isQuestion(body: string): boolean {
  const t = body.replace(/```[\s\S]*?```/g, '').replace(/\s+$/, '');
  return /[?？]["'”’)\]]*$/.test(t);
}

/** The first line of a message, shortened for a list. */
export function firstLine(body: string, max = 140): string {
  const line = body.split('\n').map((x) => x.trim()).find((x) => x.length > 0) ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

const hm = (s: string): number => { const [h, m] = s.split(':').map(Number); return (h || 0) * 60 + (m || 0); };
const dateOf = (t: number): string => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/**
 * Minutes between two moments that fall inside working hours on working days (local time). Looks at
 * no more than 62 days, so an item left for months still counts quickly.
 */
export function workingMinutes(from: number, to: number, day: { start: string; end: string; isWorkday: (date: string) => boolean }): number {
  if (to <= from) return 0;
  const startMin = hm(day.start);
  const endMin = hm(day.end);
  if (endMin <= startMin) return 0;
  let total = 0;
  const d = new Date(from);
  d.setHours(0, 0, 0, 0);
  for (let i = 0; i < 62 && d.getTime() < to; i++) {
    if (day.isWorkday(dateOf(d.getTime()))) {
      const a = d.getTime() + startMin * 60_000;
      const b = d.getTime() + endMin * 60_000;
      const lo = Math.max(a, from);
      const hi = Math.min(b, to);
      if (hi > lo) total += (hi - lo) / 60_000;
    }
    d.setDate(d.getDate() + 1);
  }
  return Math.floor(total);
}

declare module './protocol.ts' {
  interface Ops {
    /** Mark a message of my own as waiting for an answer. askedIds: people @mentioned (the app reads them from an encrypted message); ignored in a Direct of two. */
    'waiting.mark': { req: { messageId: string; askedIds?: string[] }; res: WaitingItem };
    /** Got it: the asker clears their own item. */
    'waiting.clear': { req: { messageId: string }; res: { ok: true } };
    /** Not mine: someone asked clears it on their side; the asker is told. */
    'waiting.notMine': { req: { messageId: string }; res: { ok: true } };
    'waiting.list': { req: void; res: WaitingLists };
    /** Record a nudge (once a working day); the app then posts NUDGE_TEXT under the message itself. */
    'waiting.nudge': { req: { messageId: string }; res: WaitingItem };
    /** The app saw that a Direct message it just sent is a question (ids only, never text): Nib may offer to track it later. */
    'waiting.question': { req: { messageId: string }; res: { ok: true } };
  }
  interface Events {
    /** My lists changed (marked, answered, cleared, nudged): fetch them again. */
    'waiting.changed': { messageId: string };
  }
}
