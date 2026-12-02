// The Office Intelligence Graph: everything the office has on a subject, from its meetings
// (what was said, minutes), threads, decisions, action points and documents, joined through the
// people involved, laid out in time, with what is late, what is still open, the latest status and
// anything that contradicts itself. Every item points back to where it came from. Only what the
// person asking may read is in it. See docs/MEETINGS.md, "Office memory".
import type { DecisionRecord } from './decisions.ts';

export interface GraphSnippet { kind: 'line' | 'message'; id: string; at: number; who: string; text: string; occurrenceId: string | null; convId: string | null }
export interface GraphMeeting { occurrenceId: string; title: string; no: string; startedAt: number; convId: string; score: number; hits: GraphSnippet[] }
export interface GraphPerson { userId: string | null; name: string; guest: boolean; count: number; roles: string[] }
export interface GraphAction { id: string; ref: string; text: string; ownerName: string | null; due: string | null; status: 'open' | 'done' | 'dropped'; overdue: boolean; dueMoved: number; convId: string; messageId: string; occurrenceId: string | null; createdAt: number; doneAt: number | null }
export interface GraphDocument { fileId: string | null; name: string; at: number; who: string; convId: string | null; messageId: string | null; via: 'shared' | 'decision' }
export interface GraphEvent { at: number; kind: 'meeting' | 'decision' | 'action' | 'done' | 'message' | 'document'; text: string; ref: string | null; id: string; occurrenceId?: string | null; convId?: string | null }
export interface GraphConflict { a: { id: string; ref: string; statement: string }; b: { id: string; ref: string; statement: string }; why: 'linked' | 'same subject, both standing' }
export interface Dossier {
  q: string;
  meetings: GraphMeeting[];
  people: GraphPerson[];
  decisions: DecisionRecord[];
  actions: GraphAction[];
  documents: GraphDocument[];
  messages: GraphSnippet[];
  timeline: GraphEvent[];
  delays: Array<{ text: string; ref: string; id: string }>;
  unresolved: Array<{ text: string; kind: 'action' | 'question' | 'decision'; ref: string | null; occurrenceId: string | null }>;
  latest: { at: number; text: string } | null;
  conflicts: GraphConflict[];
  /** The office model may write an answer from these (it is off or not ready otherwise). */
  canAnswer: boolean;
}
export interface GraphAnswer { text: string; points: Array<{ text: string; cites: number[] }>; sources: GraphSnippet[]; model: string; dropped: number }

declare module './protocol.ts' {
  interface Ops {
    /** Everything on a subject the asker may read. */
    'graph.ask': { req: { q: string }; res: Dossier };
    /** A written answer from the office model, every sentence citing what it came from. */
    'graph.answer': { req: { q: string }; res: GraphAnswer };
  }
}
