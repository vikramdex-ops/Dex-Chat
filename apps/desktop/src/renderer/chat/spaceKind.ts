// The three kinds of Space, told apart in one place: a group (people working together), a project
// group (one with a project number) and a meeting's chat (a private Space the hub makes for a
// call, a Calendar meeting's thread or a webinar's backstage). The hub writes no kind on a Space, so
// meeting chats are known by the name and topic it gives them (apps/hub/src/meetings.ts, meet-threads.ts).
import { JOB_RE as JOB } from '@dex/core';
import type { Conversation } from '@dex/core';

export type SpaceKind = 'group' | 'project' | 'meeting';
export type MeetingSort = 'thread' | 'call' | 'backstage';

type Conv = Pick<Conversation, 'kind' | 'name' | 'topic' | 'private' | 'everyone'> & Pick<Partial<Conversation>, 'project'>;

const ID = String.raw`\d{3}-\d{3}-\d{3}`;

// the topics the hub writes
const TOPIC_THREAD = /^Meeting thread: /;
const TOPIC_CALL = new RegExp(`^Meeting ${ID}`);
const TOPIC_BACKSTAGE = new RegExp(`^Webinar ${ID}:`);
// the names, for when someone has changed the topic since. A taken name gets " (2)" (a thread) or
// the meeting ID after it (a call, a backstage), or becomes "Meeting <id>" with the ID unformatted.
const NAME_THREAD = / · meeting( \(\d+\))?$/;
const NAME_BACKSTAGE = new RegExp(` · backstage( \\(\\d+\\))?( ${ID})?$`);
const NAME_CALL = [
  new RegExp(` · ${ID}( \\(\\d+\\))?$`),
  new RegExp(` · .* ${ID}$`),
  new RegExp(`'s room ${ID}$`),
  new RegExp(`^Meeting (${ID}|\\d{9})$`),
];

/** Which kind of meeting chat a Space is, or null for one people made. */
function meeting(c: Conv): MeetingSort | null {
  if (c.kind !== 'space' || !c.private || c.everyone) return null;
  const topic = c.topic ?? '';
  const name = c.name ?? '';
  if (TOPIC_BACKSTAGE.test(topic)) return 'backstage';
  if (TOPIC_THREAD.test(topic)) return 'thread';
  if (TOPIC_CALL.test(topic)) return 'call';
  if (NAME_BACKSTAGE.test(name)) return 'backstage';
  if (NAME_THREAD.test(name)) return 'thread';
  if (NAME_CALL.some((re) => re.test(name))) return 'call';
  return null;
}

/**
 * A Space's project number: the field the hub keeps for it. A hub from before the field sends none, and
 * the number is read from the Space's text as it always was (a meeting chat: its name only, as its topic is the hub's).
 */
export function jobCode(c: Conv): string | null {
  if (c.kind !== 'space' || c.everyone) return null;
  if (c.project !== undefined) return c.project;
  const text = meeting(c) ? c.name ?? '' : `${c.name ?? ''} ${c.topic ?? ''}`;
  return text.match(JOB)?.[0] ?? null;
}

/** The job number in what someone is typing as a new Space's name (what the project number field offers). */
export function jobCodeIn(name: string, topic = ''): string | null {
  return `${name} ${topic}`.match(JOB)?.[0] ?? null;
}

/** A Space's kind; null for a Direct conversation. The Office Space is always a group. */
export function spaceKind(c: Conv): SpaceKind | null {
  if (c.kind !== 'space') return null;
  if (c.everyone) return 'group';
  if (meeting(c)) return 'meeting';
  return jobCode(c) ? 'project' : 'group';
}

/** A meeting chat's sort: a Calendar meeting's thread, a call's chat, or a webinar's backstage. */
export function meetingSort(c: Conv): MeetingSort | null {
  return meeting(c);
}

/** The kind in words, as people read it ('Group', 'Project group', 'Meeting chat', 'Webinar backstage'). */
export function kindLabel(c: Conv): string | null {
  const k = spaceKind(c);
  if (!k) return null;
  if (k === 'meeting') return meeting(c) === 'backstage' ? 'Webinar backstage' : 'Meeting chat';
  return k === 'project' ? 'Project group' : 'Group';
}

/** The glyph for a conversation in lists that show an icon rather than a tile (an IconName in ui.tsx). */
export function kindIcon(c: Conv): 'direct' | 'grid' | 'drawing' | 'video' | 'mic' {
  const k = spaceKind(c);
  if (k === 'meeting') return meeting(c) === 'backstage' ? 'mic' : 'video';
  return k === 'project' ? 'drawing' : k ? 'grid' : 'direct';
}

/** The short tag after a Space's name in the list: its job number, or Meeting / Backstage; none for a group. */
export function kindTag(c: Conv): { text: string; code: boolean } | null {
  const k = spaceKind(c);
  if (k === 'meeting') return { text: meeting(c) === 'backstage' ? 'Backstage' : 'Meeting', code: false };
  if (k === 'project') return { text: jobCode(c)!, code: true };
  return null;
}
