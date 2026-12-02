// Decision DNA: every decision a meeting confirms gets a permanent identity (DEC-2026-001), with
// who proposed and approved it, the meeting and the moment it was settled (the transcript lines
// that show it), the documents and action points that go with it, how far it is implemented, and
// links to the decisions before and after it on the same subject. Candidates come from the AI
// minutes, from decisions heard in speech, or are written by hand; none gets a number until the
// organiser, note-taker or another member of the thread records it. See docs/MEETINGS.md, "Decision DNA".
import { words } from './minutes.ts';

export type DecisionStatus = 'approved' | 'rejected' | 'deferred' | 'superseded';
export type ImplementationState = 'pending' | 'in-progress' | 'done' | 'not-needed';
export type DecisionLinkKind = 'related' | 'supersedes' | 'superseded-by' | 'conflicts';
export interface DecisionPerson { id: string | null; name: string }
export interface DecisionEvidence { at: number; speaker: string; text: string; lineId?: string | null; messageId?: string | null }
export interface DecisionDocument { kind: 'file' | 'path' | 'ref'; id?: string | null; name: string }
export interface DecisionLink { id: string; ref: string; statement: string; kind: DecisionLinkKind; at: number }

export interface DecisionRecord {
  id: string;
  /** DEC-2026-001 */
  ref: string;
  statement: string;
  status: DecisionStatus;
  /** From its action points (pending, in progress, done), or set by hand (not needed, done). */
  implementation: ImplementationState;
  proposedBy: DecisionPerson | null;
  approvedBy: DecisionPerson | null;
  occurrenceId: string | null;
  convId: string;
  meetingTitle: string;
  decidedAt: number;
  evidence: DecisionEvidence[];
  documents: DecisionDocument[];
  actionIds: string[];
  links: DecisionLink[];
  /** Where it came from: the AI minutes, speech, the register by hand, a Decision message. */
  source: 'ai' | 'speech' | 'register' | 'message';
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

/** A decision heard or drafted in a meeting, waiting to be recorded or dismissed. */
export interface DecisionDraft {
  id: string;
  occurrenceId: string;
  statement: string;
  status: DecisionStatus;
  proposedBy: DecisionPerson | null;
  approvedBy: DecisionPerson | null;
  at: number;
  evidence: DecisionEvidence[];
  source: 'ai' | 'speech';
  /** Earlier decisions on what looks like the same subject, best first. */
  related: Array<{ id: string; ref: string; statement: string; score: number; kind: DecisionLinkKind }>;
  state: 'open' | 'recorded' | 'dismissed';
  recordId: string | null;
}

/** A decision's page: the record, the decisions linked to it, and the meetings that discussed its subject again. */
export interface DecisionPage {
  record: DecisionRecord;
  linked: DecisionRecord[];
  discussed: Array<{ occurrenceId: string; title: string; at: number; text: string; score: number }>;
  mayEdit: boolean;
}

export const decisionRef = (year: number, n: number): string => `DEC-${year}-${String(Math.max(1, n)).padStart(3, '0')}`;

/** Implementation as the decision's action points show it (a state set by hand wins when no point says otherwise). */
export function implementationOf(actions: Array<{ status: 'open' | 'done' | 'dropped' }>, manual: ImplementationState | null): ImplementationState {
  const live = actions.filter((a) => a.status !== 'dropped');
  if (!live.length) return manual ?? 'pending';
  if (live.every((a) => a.status === 'done')) return 'done';
  return live.some((a) => a.status === 'done') || manual === 'in-progress' ? 'in-progress' : 'pending';
}

// ---------------------------------------------------------------- same subject?
const STOP = new Set(words('the a an and or but of to in on at for with from by is are was were be been will would should could can we they it this that these those our their as not no yes all any each per into onto over under about after before also just only then than so very more most less least new use using used make made go going get got do done agreed agree agrees decided decide decides decision decisions team noted felt proposed approved instead now going'));
const stem = (w: string) => (/\d/.test(w) || w.length < 5 ? w : w.replace(/(?:ings?|ed|es|s)$/, ''));
/** The words that carry a subject: no small words, lightly stemmed, codes and numbers kept. */
export function subjectWords(text: string): string[] {
  return words(text).filter((w) => !STOP.has(w) && (w.length > 2 || /\d/.test(w))).map(stem);
}

/**
 * How alike two subjects are, 0..1: shared words weighted by how rare they are in the office's
 * decisions (`df`: in how many of `n` decisions each word appears). Codes, line numbers and project
 * numbers count for more. A cheap first pass; the language model judges the closest few.
 */
export function subjectScore(a: string, b: string, df: Map<string, number>, n: number): number {
  const A = new Set(subjectWords(a));
  const B = new Set(subjectWords(b));
  if (!A.size || !B.size) return 0;
  // rarity only counts once the register is big enough to say what is rare
  const w = (t: string) => (n >= 20 ? Math.log((n + 1) / ((df.get(t) ?? 0) + 1)) + 1 : 1) + (/\d|\//.test(t) ? 1 : 0);
  let shared = 0, total = 0;
  for (const t of new Set([...A, ...B])) { const x = w(t); total += x; if (A.has(t) && B.has(t)) shared += x; }
  return total ? shared / total : 0;
}

declare module './protocol.ts' {
  interface Ops {
    /** Drafts of an occurrence still waiting. */
    'dec.drafts': { req: { occurrenceId: string }; res: { drafts: DecisionDraft[] } };
    /** Record a decision (from a draft, or written by hand in a thread); returns the record with its DEC number. */
    'dec.record': { req: { draftId?: string; convId?: string; occurrenceId?: string | null; statement: string; status?: DecisionStatus; proposedBy?: DecisionPerson | null; approvedBy?: DecisionPerson | null; actionIds?: string[]; documents?: DecisionDocument[]; links?: Array<{ id: string; kind: DecisionLinkKind }> }; res: DecisionRecord };
    'dec.dismiss': { req: { draftId: string }; res: DecisionDraft };
    /** The register: decisions this person may read, newest first, by words, status, person or thread. */
    'dec.list': { req: { q?: string; status?: DecisionStatus | 'open'; personId?: string; convId?: string; occurrenceId?: string; before?: string }; res: { decisions: DecisionRecord[]; next: string | null } };
    'dec.get': { req: { id?: string; ref?: string }; res: DecisionPage };
    /** Change its status, implementation, words, action points, documents or links (who recorded it, the organiser, administrators). */
    'dec.update': { req: { id: string; statement?: string; status?: DecisionStatus; implementation?: ImplementationState; actionIds?: string[]; documents?: DecisionDocument[]; link?: { id: string; kind: DecisionLinkKind } | null; unlink?: string }; res: DecisionRecord };
  }
  interface Events {
    'dec.draft': DecisionDraft;
    'dec.draftAnswered': DecisionDraft;
    'dec.updated': DecisionRecord;
  }
}
