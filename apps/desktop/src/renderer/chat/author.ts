// The name on a message. The people list has it while its writer is in the conversation; after they have
// left, the message itself carries it (authorName), and one loaded before that keeps the name it was shown with.
import type { PublicUser } from '@dex/core';

const shown = new Map<string, string>();

/** The writer's name, or undefined when there is nothing to call them by. */
export function authorOf(m: { authorId: string; authorName?: string }, users: ReadonlyMap<string, Pick<PublicUser, 'displayName'>>): string | undefined {
  const name = users.get(m.authorId)?.displayName;
  if (name) { shown.set(m.authorId, name); return name; }
  return m.authorName ?? shown.get(m.authorId);
}
