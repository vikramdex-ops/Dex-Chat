# Waiting on

Questions get lost in chat. **Waiting on** lets a person mark a message of their own as waiting for an
answer. It then stays on their Desk until someone answers it, and the people it asks see it on
theirs.

Code: `packages/core/src/waiting.ts` (types, ops, `isQuestion`, `workingMinutes`), `apps/hub/src/waiting.ts`
(tables, answering, lists, Nib's offer), `apps/desktop/src/renderer/desk/waiting.ts` and
`views/DeskWaiting.tsx` (the Desk tab), `chat/Pane.tsx` (the mark and the menu item), `nib/cards.tsx`
(Nib's offer card).

## Marking

- Open the menu on your own message and choose **Later ▸ Waiting for an answer**. A small amber
  **WAITING** mark appears after the message, and only you see it. **Stop waiting for an answer**
  takes the mark off again.
- You can mark only your own messages. A deleted message, a locked (undecryptable) message, a poll,
  a form, or a message that has not reached the hub yet cannot be marked.
- **Who is asked:**
  - In a Direct with one other person, that person is asked.
  - Anywhere else, the people the message @mentions are asked. Guests, bots and `@all` are never
    asked.
  - When nobody is named, nobody is asked. The item is then on your own list only, and any reply
    from anyone answers it.
- In an encrypted conversation the hub cannot read the mentions. Your app names the people itself,
  and the hub keeps ids only.

## Answering

An item clears itself, from both sides, when one of the people asked does any of these:

- replies in its side-track;
- replies quoting it;
- reacts with ✔, ✔️, ✅, ☑️ or 👍;
- writes anything after it in a Direct of two.

When nobody was named, the same actions answer it from anyone except the asker. A reaction from
someone who was not asked does not answer it.

## Desk ▸ Waiting on

The Desk has a **Waiting on** tab, which shows a count. It has two lists, oldest first, and each
shows its first 200 items:

- **I'm waiting on.** Each item shows:
  - the first line of the message;
  - who was asked, marked *on leave, back 8 Dec* (from their leave note), *left the office*, or
    *says it is not theirs*;
  - its age in working time (the office's working days and hours from Nib's settings, so a weekend
    does not count);
  - *nudged today*, when a nudge has gone.

  The buttons are **Nudge** and **Got it** (which clears the item yourself).
- **Asked of me.** Each item shows the first line, who asked and the age. The buttons are **Reply**,
  which opens the message, and **Not mine**, which takes it off your list. The asker then sees that it
  is not yours.

**Nudge** posts "Gentle nudge on this when you can." under the message, in its side-track, or as a
side-track reply that also goes to the conversation. You can nudge an item once a working day. Nudge
is not offered on a non-working day, or when everyone asked is on leave, has left or said Not mine.
Your app posts the nudge itself, so an encrypted Direct stays sealed.

For an encrypted message the hub never has the text: each app shows the first line from its own copy.

## Nib's offer

When you send a question in a Direct of two, your app sees it. A question is a message whose last
sentence ends with a question mark, not counting code blocks. The app tells the hub the message id
only, never the text.

If the other person writes nothing in that Direct for **two working hours**, Nib offers once:
"Still waiting on Ravi? …". The offer card has two buttons, **Track it** and **Open the question**.
Nib makes the offer:

- at most **two a day** per person;
- only on a working day;
- only while you are online;
- never while you are in a Room or a meeting, or on Do not disturb or Heads-down.

A question that was answered, deleted or already marked is not offered. An unoffered question is
forgotten after 14 days.

## Privacy

- Nobody but the asker and the people asked sees an item. No lead, manager or administrator sees
  either list.
- Nothing goes into day sheets, registers, reports or exports.
- When a message is purged under the retention rules, its item goes with it.

## Not built (yet)

- No keyboard shortcut to mark a message.
- No outbox: marking while the hub is unreachable fails, and you try again.
- When a person asked leaves the office, the item does not move to whoever took over their work. It
  shows *left the office*, and the asker can clear it or ask again.
