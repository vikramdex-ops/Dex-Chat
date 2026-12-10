// Sending one message to the hub, and reading a conversation up to a message: the rules on their own,
// so they can be tested without the window (chat/store.ts uses them).

export type DeliverResult<T> = { ok: true; saved: T } | { ok: false; error: string };

/** Errors that mean the hub could not be reached (worth trying again), not that it refused the message. */
export const unreachable = (message: string): boolean => /not connected|timed out|closed/i.test(message);

/**
 * Three tries, 1.5 s and 3 s apart, then it fails. With `untilSent` (a reply typed in a notification,
 * docs/NOTIFICATION-REPLY.md) it does not fail while the hub is away: `untilSent` is called (to tell
 * the person once) and it tries again each time `hubBack` resolves.
 */
export async function deliverWithRetry<T>(send: () => Promise<T>, o: { untilSent?: () => void; hubBack: () => Promise<void>; sleep?: (ms: number) => Promise<void> }): Promise<DeliverResult<T>> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return { ok: true, saved: await send() };
    } catch (err) {
      const msg = (err as Error).message;
      if (!unreachable(msg)) return { ok: false, error: msg };
      if (attempt >= 2) {
        if (!o.untilSent) return { ok: false, error: 'Not sent. The hub is unreachable.' };
        o.untilSent();
        await o.hubBack();
        continue;
      }
      await sleep(1500 * (attempt + 1));
    }
  }
}

/** The newest message of a conversation the hub has told us of: its last message or its newest side-track reply. */
export function newestId(c: { lastMessage: { id: string } | null; lastReplyId?: string | null }): string | null {
  const a = c.lastMessage?.id ?? null;
  const b = c.lastReplyId ?? null;
  return a && b ? (a > b ? a : b) : a ?? b;
}

/**
 * Mark read up to one message (from a notification): the counts clear only when nothing newer has
 * come since, side-track replies included. Null when it is read that far already.
 */
export function readUpTo<C extends { unread: number; mentions: number; lastReadId: string | null; lastMessage: { id: string } | null; lastReplyId?: string | null }>(c: C, messageId: string): C | null {
  if (c.lastReadId && c.lastReadId >= messageId) return null;
  const newest = newestId(c);
  const newer = !!newest && newest > messageId;
  return { ...c, unread: newer ? c.unread : 0, mentions: newer ? c.mentions : 0, lastReadId: messageId };
}
