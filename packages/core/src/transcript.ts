// Meeting transcripts: what was said aloud, turned into text on the office's own PCs (never on a
// server outside the office). Each desktop app writes down its own person's microphone, so every
// line carries an exact speaker; one desktop in the Room (the scribe) also writes down whoever has
// no desktop app (browser guests, phones). The hub keeps the lines with the occurrence; the recap
// shows them, the minutes are written from them, and spoken action points become suggestions the
// note-taker confirms. See docs/MEETINGS.md, "Transcripts and minutes".
import { actionTrigger, parseAction } from './meet-threads.ts';
import type { ActionParseContext } from './meet-threads.ts';
import type { Minutes } from './minutes.ts';

/** One stretch of speech, as text. */
export interface TranscriptLine {
  id: string;
  occurrenceId: string;
  /** The speaker: a colleague's id or a guest's web id. */
  userId: string;
  name: string;
  guest: boolean;
  /** When the words started and stopped (ms). */
  at: number;
  endAt: number;
  text: string;
}

/** A line as a desktop app sends it: whose voice (a device in the Room, or its own), when, what. */
export interface HeardLine { deviceId?: string; at: number; endAt: number; text: string }

/** An action point heard in the meeting, waiting for the note-taker (or anyone who may log one) to log or dismiss it. */
export interface SpokenSuggestion {
  id: string;
  occurrenceId: string;
  kind: 'action';
  /** The words as the minutes word it. */
  task: string;
  ownerId: string | null;
  ownerName: string | null;
  due: string | null;
  /** Who said it, when, and the words themselves. */
  speakerId: string;
  speakerName: string;
  at: number;
  quote: string;
  state: 'open' | 'logged' | 'dismissed';
  /** The action point it became. */
  actionId: string | null;
}

export const TRANSCRIPT_TEXT_MAX = 2000;
/** Lines one request may carry. */
export const HEARD_BATCH_MAX = 40;
export const TRANSCRIPT_PAGE = 300;

// ---------------------------------------------------------------- action points said aloud
// Spoken words rarely start with "AP:". These are the ways people hand out work in a meeting.
const SPOKEN_TRIGGER = /\b(?:action(?:\s+point|\s+item)?|ap|to[- ]?do)\s*(?:for\s+([\p{L}][\p{L}.'-]*(?:\s+[\p{L}][\p{L}.'-]*)?))?\s*(?:is|will be|[:,–—-])\s*/iu;
/** "Ravi, can you send…", "Meera please check…" */
const ASK = /^(?:so\s+|and\s+|ok(?:ay)?\s*,?\s*|right\s*,?\s*)?@?([\p{L}][\p{L}.'-]*(?:\s+[\p{L}][\p{L}.'-]*)?)\s*,?\s+(?:can you|could you|would you|will you|please|pls|kindly|you(?:'ll| will)? need to|you should|make sure (?:you|to))\s+(.+)$/iu;
/** "Ravi will send…", "Ravi to send…", "Ravi is going to send…" */
const WILL = /^(?:so\s+|and\s+|then\s+|ok(?:ay)?\s*,?\s*)?@?([\p{L}][\p{L}.'-]*(?:\s+[\p{L}][\p{L}.'-]*)?)\s+(?:will|to|is going to|is gonna|shall|has to|needs to|must|should)\s+(.+)$/iu;
/** "I'll send…", "I will check…", "let me check…" (the speaker owns it) */
const SELF = /^(?:so\s+|and\s+|ok(?:ay)?\s*,?\s*|yes\s*,?\s*|sure\s*,?\s*)?(?:i(?:'ll| will| shall| am going to| can| need to| have to)|let me|i'm going to|i'm gonna)\s+(.+)$/iu;
/** "we need to send… by Friday", "someone has to check…" (no owner yet) */
const NEED = /^(?:so\s+|and\s+)?(?:we|someone|somebody|the team)\s+(?:need to|needs to|have to|has to|must|should)\s+(.+)$/iu;
/** Verbs of work: a sentence that hands out work uses one ("send", "check", "update"…), not "think" or "be". */
const WORK = /\b(?:send|share|check|review|update|revise|prepare|draft|issue|submit|mail|email|call|confirm|finali[sz]e|complete|finish|fix|raise|book|arrange|schedule|follow up|coordinate|verify|validate|compile|collect|upload|circulate|forward|contact|reply|respond|ask|get|give|provide|make|create|set up|look into|investigate|sort out|close|resolve|approve|sign|order|buy|install|test|run|model|route|mark up|markup|redline|extract|plot|print|scan|calculate|design|estimate|quote|clarify|inform|tell|remind|discuss|present|attend|visit|inspect|measure|correct|change|add|remove|replace|move|align|merge|finish|deliver|hand over|handover|chase)\b/i;
const NOT_WORK = /\b(?:think|guess|believe|hope|feel|mean|know|remember|see you|talk to you|be there|be back|join|hear|speak|go ahead and share my screen|share my screen|share the screen)\b/i;

export interface SpokenAction { task: string; owner: { id: string | null; name: string } | null; due: string | null; confidence: number }

/**
 * Read an action point from words said aloud (one stretch of speech, cleaned): "Action point for
 * Ravi: send the GA by Friday", "Ravi, can you send the GA by Friday?", "Meera will check the
 * nozzle loads next week", "I'll update the MTO" (the speaker owns it). Null when the words do not
 * hand out work. Confidence is 0..1: an explicit "action point" is surest, a bare "we need to" least.
 */
export function spokenAction(input: string, ctx: ActionParseContext & { speaker: { id: string | null; name: string } }): SpokenAction | null {
  const text = String(input ?? '').replace(/\s+/g, ' ').trim().replace(/[?.!]+$/, '');
  if (text.length < 8 || text.length > 400) return null;
  const typed = actionTrigger(text);
  if (typed !== null) return finish(parseAction(typed, ctx), 0.95);
  const t = SPOKEN_TRIGGER.exec(text);
  if (t) {
    const rest = text.slice(t.index + t[0].length);
    const p = parseAction(t[1] ? `${t[1]} to ${rest}` : rest, ctx);
    return finish(p, 0.9);
  }
  // "let me share my screen", "I think so": no work in what is left
  if (NOT_WORK.test(text) && !WORK.test(text.replace(new RegExp(NOT_WORK.source, 'gi'), ' '))) return null;
  const ask = ASK.exec(text);
  if (ask && WORK.test(ask[2])) {
    const p = parseAction(`${ask[1]} to ${ask[2]}`, ctx);
    if (p.owner) return finish(p, 0.8);
  }
  const will = WILL.exec(text);
  if (will && WORK.test(will[2]) && !/^(?:we|it|this|that|there|they|he|she|you|i|which|what|who)$/i.test(will[1].trim())) {
    const p = parseAction(`${will[1]} to ${will[2]}`, ctx);
    if (p.owner) return finish(p, p.due ? 0.8 : 0.65);
  }
  const self = SELF.exec(text);
  if (self && WORK.test(self[1].split(/\s+/).slice(0, 4).join(' '))) {
    const p = parseAction(self[1], ctx);
    p.owner = ctx.speaker;
    return finish(p, p.due ? 0.75 : 0.6);
  }
  const need = NEED.exec(text);
  if (need && WORK.test(need[1].split(/\s+/).slice(0, 4).join(' '))) {
    const p = parseAction(need[1], ctx);
    if (p.due || p.owner) return finish(p, 0.55);
  }
  return null;

  function finish(p: ReturnType<typeof parseAction>, confidence: number): SpokenAction | null {
    const task = p.task.replace(/^(?:to|please|pls|kindly)\s+/i, '').replace(/\s+(?:please|okay|ok|right)$/i, '').trim();
    if (task.split(/\s+/).length < 2) return null;
    return { task: task[0].toLocaleUpperCase() + task.slice(1), owner: p.owner, due: p.due, confidence };
  }
}

/** Suggestions at or above this confidence are shown. */
export const SUGGEST_MIN = 0.6;

// ---------------------------------------------------------------- the protocol, extended
declare module './protocol.ts' {
  interface RoomParticipant {
    /** This device writes down its own person's voice (a desktop app with a speech model). */
    stt?: boolean;
  }
  interface RoomInfo {
    /** Speech in this Room is written down for its recap (the office allows it, and it is a meeting). */
    transcribe?: boolean;
    /** The office language model on the hub is ready and will write this meeting's minutes when it ends (the rules write them otherwise). */
    aiMinutes?: boolean;
    /** Someone in a Direct call asks to make it a meeting that is written down: who, when, and who has agreed so far. */
    writeAsk?: { by: string; at: number; agreed: string[] };
    /** This Room began as a Direct call that was not written down; it became a meeting at this moment. Nothing before it is written. */
    writtenFrom?: number;
  }
  interface OfficePolicy {
    /** Meetings are written down as text on the office's PCs, for their recap and minutes (on unless an administrator turns it off). */
    allowTranscription?: boolean;
    /** Words the speech models should know: names, project codes, client names (one per line). */
    vocabulary?: string[];
  }
  interface Ops {
    /** Captions on this device: the Room's lines as they are written reach it (room.caption). Nobody else sees a change. */
    'room.captions': { req: { roomId: string; on: boolean }; res: { ok: true } };
    /** Lines heard in a Room: this device's own person, or (the scribe) people with no desktop app. */
    'room.heard': { req: { roomId: string; lines: HeardLine[] }; res: { ok: true; saved: number } };
    /** In a Direct call (never written down): ask everyone else in it to make it a meeting that is written down from then on. */
    'room.write.ask': { req: { roomId: string }; res: RoomInfo };
    /** Answer that ask. When everyone has agreed the call goes on as an instant meeting; one "no" leaves it as it was. */
    'room.write.answer': { req: { roomId: string; agree: boolean }; res: RoomInfo };
    /** A page of an occurrence's transcript (search by words or speaker). */
    'meet.transcript': { req: { occurrenceId: string; after?: string; q?: string }; res: { lines: TranscriptLine[]; next: string | null; total: number } };
    /** The occurrence's minutes, written from its transcript, chat, agenda and register. */
    'meet.minutes': { req: { occurrenceId: string }; res: Minutes };
    /** An occurrence's spoken suggestions still waiting. */
    'meet.suggestions': { req: { occurrenceId: string }; res: { suggestions: SpokenSuggestion[] } };
    /** Logged as an action point (its id), or dismissed. */
    'meet.suggestion.answer': { req: { id: string; state: 'logged' | 'dismissed'; actionId?: string | null }; res: SpokenSuggestion };
    /** Delete lines from a saved transcript: anyone their own words; the organiser, note-taker and administrators any. The minutes are written again from what is left. */
    'meet.transcript.delete': { req: { occurrenceId: string; ids: string[] }; res: { deleted: number } };
    /** The office's vocabulary (everyone reads it; administrators change it through policy.set). */
    'speech.vocabulary': { req: Record<string, never>; res: { words: string[] } };
  }
  interface Events {
    /** To a device with captions on: a line was written. */
    'room.caption': { roomId: string; line: TranscriptLine };
    /** To everyone in a Direct call: the ask to write it down was declined (by: null, nobody answered in time), so nothing changed. */
    'room.write.declined': { roomId: string; by: string | null };
    /** To the host, co-hosts and note-taker in the Room: an action point was heard. */
    'meet.suggestion': SpokenSuggestion;
    /** A suggestion was logged or dismissed (the others' cards go). */
    'meet.suggestionAnswered': SpokenSuggestion;
  }
}

declare module './meet-threads.ts' {
  interface MeetRecap {
    /** What was said aloud (its first page), when the meeting was written down. */
    transcript?: { lines: TranscriptLine[]; next: string | null; total: number };
    /** Minutes written from the transcript, the meeting chat, the agenda and the register. */
    minutes?: Minutes;
    /** Action points heard and not yet logged or dismissed. */
    suggestions?: SpokenSuggestion[];
  }
  interface RecapParts {
    minutes?: boolean;
    transcript?: boolean;
  }
}
