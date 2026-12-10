# Automations

Automations are rules that act when something happens in a conversation: a drawing is shared, a
message gets a ✅, someone votes in a poll, a message says “stop work”, someone mentions the
Document Review group. A rule is drawn as a small schematic on a ruled sheet, read left to right:

**When** (one trigger) → **Only if** (any number of conditions, all must hold) → **Then** (steps, in order)

The hub runs the rules, so they work whoever is online. Every rule keeps a log of its last 50 runs.

Automations react to one conversation. Bots that act when *another bot's* request is sent, moves
or closes, or when someone goes on leave, and bots that do things on a schedule, are part of the
bot maker instead: see [`BOT-NETWORK.md`](BOT-NETWORK.md).

## Where to find them

- **In a conversation:** the header’s **More** menu → **Automations…** lists that conversation’s
  rules. Everyone in the conversation can see them.
- **Control room → Automations:** every rule in the office, rules that watch every Space, and the
  setting for webhooks on the office network (below).

## Who can change them

| Rule | Who can add, change, turn on or off, or remove it |
| --- | --- |
| For one conversation | The person who started it, its moderators, and administrators who are in it |
| For every Space (office-wide) | Administrators |

Guests cannot make rules, and cannot open a conversation’s rules or their run logs (the hub sends
them neither): they see only the mark on a message. Administrators see every rule in the Control room but change a
conversation’s rules only if they are in it. Every change is in the Control room’s audit log
(created, changed, turned on or off, removed). A rule acts for its owner: once the owner leaves the
conversation (or, for an office-wide rule, stops being an administrator), it stops running and its
run log says why. Someone who manages the conversation can remove it or save it as their own.

Office-wide rules watch **Spaces** only. Direct conversations are private: only rules made for that
Direct conversation see it, and its end-to-end encrypted text is never read by the hub (a keyword
or mention rule cannot match it; a rule about files still can).

## Triggers

| Trigger | Runs when | Options |
| --- | --- | --- |
| A file is attached | A new message has a file | File types (pdf, dwg, xlsx…), a name pattern (`GA-*`, or a word in the name) |
| Someone reacts | A reaction is added to a message | The reaction (an emoji or an office emoji such as `:approved:`); only on messages written by some people |
| A vote, form answer or Decision | Someone votes in a poll, answers a form, or reaches the end of their path through a Decision (`response.confirmed`) | Polls, forms, Decisions or all; only one choice (for a form, the answer to its first multiple-choice question; for a Decision, the option that closed it, or the option before a written answer) |
| A message has these words | A new message has any of the words (whole words, any capitals) or matches a regular expression | Words separated by commas, or a pattern; capitals must match |
| Someone is mentioned | A new message mentions one of the people, or anyone in a group | People and groups |

Voting again for the same choice does not run a rule twice; changing a vote to a new choice does.
Regular expressions are checked before they are saved: patterns longer than 200 characters,
back-references, look-arounds and repeated groups that themselves repeat or branch (the shapes
that can take a very long time) are refused, and only the first 4,000 characters of a message are
checked.

## Conditions

| Condition | Holds when |
| --- | --- |
| Only in these conversations | It happened in one of the chosen Spaces (useful for office-wide rules) |
| Only when it is these people | Whoever wrote, reacted or answered is one of the people or groups (or, with “leave these people out”, is not) |
| Only at these times | On the chosen days between two times on the hub’s clock (the same time twice means all day), or outside them |
| Only these files | An attached file has one of the types, or a name like the pattern |

A **group** is a department from **Control room → Organisation**, with the departments under it.

## Steps

| Step | What it does |
| --- | --- |
| Read the PDF title block | Reads the attached PDF on the hub and finds the drawing title, revision and number (see below) |
| Notify people | A Direct message from the Dexterity Connect system bot, with a link to the message it is about |
| Post a message | Posts in a Space as **Automations**: the Space where it happened, or another Space |
| Reminder or To do | A reminder on someone’s Desk (due at once or later), or the message kept on their Desk as a To do |
| Tag the message | Adds a #tag, found by #tag search like a tag written in the message (it stays when the message is edited) |
| Call a webhook | POSTs to a web address (see below) |

Steps run in order. If one fails, the steps after it do not run, and the run log says why. People
in a step can be named people, groups, or **who wrote the message**, **who reacted or answered**
and **the rule’s owner**.

### Values steps can use

Messages, reminders and webhook bodies can include `{{values}}`. The editor offers the ones each
step can use.

| Value | Is |
| --- | --- |
| `{{author.name}}`, `{{actor.name}}` | Who wrote the message; who reacted, voted or answered (for a new message, the author) |
| `{{conversation.name}}`, `{{conversation.link}}` | Where it happened |
| `{{message.text}}`, `{{message.link}}` | The message (mentions as names) and a link that opens it |
| `{{file.name}}`, `{{file.type}}`, `{{file.size}}` | The file the rule is about |
| `{{reaction.emoji}}` | The reaction |
| `{{response.choice}}`, `{{response.source}}` | The choice, and `poll` or `form` |
| `{{match.text}}`, `{{match.1}}` … | The matched words, and a pattern’s groups |
| `{{mention.names}}` | The people mentioned that the rule watches for |
| `{{file.title}}`, `{{file.revision}}`, `{{file.number}}`, `{{file.line}}`, `{{file.pages}}` | From **Read the PDF title block** |
| `{{webhook.status}}`, `{{webhook.reply}}` | From **Call a webhook**: the reply’s status and its first 1,000 characters |
| `{{rule.name}}`, `{{now.date}}`, `{{now.time}}` | The rule, and the hub’s date and time |

## Reading a drawing’s title block

The hub reads PDFs itself (no outside service). It looks at the text drawn on the first 12 pages,
including title blocks drawn as forms (Form XObjects), compressed pages and fonts with Unicode
maps. It recognises:

- titles after **Title**, **Drawing title**, **Dwg title**, **Sheet title**, **Document title**
  (on the same line, in the next cell, or on up to three lines below);
- revisions after **Rev**, **Rev.**, **Revision**, **Rev No.** (`REV. A`, `Revision: 3`, `Rev B2`,
  `P2`, `C01`), or the latest row of a revision schedule;
- numbers after **Drawing No.**, **Dwg No.**, **Drg. No.**, **Document No.**, **Doc No.**;
- a pipe’s line after **Line ID** or **Line No.**, as `{{file.line}}`. It is reported as the line
  and never as the drawing number: an isometric whose drawing-number cell is blank gives a line and
  no number.

Title blocks differ from project to project, so the reader knows no template. It finds a heading by
its words, wherever it is on the sheet, and takes the cell that the sheet’s geometry gives it:

- **to its right** (`DWG NO: DDS-GA-101`), or **under it** in its column when the headings stand in
  a row over their values (`LINE ID | SHEET | REV` over `MM5162-868-OD | 1 OF 3 | E1`). The column
  runs half-way to the neighbouring headings, so a value may be left-aligned, centred or
  right-aligned. Distances are measured in the heading’s own text height, so sheet size and plot
  scale do not matter.
- **turned sheets**: each piece of text carries the direction it was drawn in, and every direction
  is read upright on its own, so a sheet plotted a quarter turn (or text at any angle) reads the same.
- **revision schedules** (`REV | DATE | DESCRIPTION`) give their latest row, whether the schedule
  grows down the sheet or up out of the title block.

It prefers “not found” to a guess:

- a blank cell stays blank: the value of the heading beside it is not borrowed;
- a value is never itself a label, a page count (`PAGE 1 OF 16`) or two bare letters under a
  heading (as likely a checker’s initials as a revision);
- a list of documents (several rows under `Document No. | Title`) is not a title block;
- two headings of equal standing that disagree give neither value;
- a revision schedule with a row that cannot be read gives no revision, since the latest may lie
  beyond it.

Only the title block’s own text counts. The file’s metadata and its name are never used: a CAD
export’s metadata title is the name of the file it was plotted from (`MM5162-868-PA.sha`), not the
drawing’s title. A sheet whose title has no heading of its own (many isometrics have only a
project title) gives a revision and a line and no title. A title’s second and third lines are taken
only when they are set like the first: one cell, the same text size, starting or centred where it does. A scan that carries a text layer from
OCR is read as well as that OCR allows. A scan (or text drawn as
lines, as some CAD fonts are) has no text layer: the step says “no text layer, could not read”, the
run is logged as **Ran, not everything**, and the steps after it still run, except a step that would
use a value the title block did not give: that step is not run (see below). There is no OCR on the
hub. Encrypted PDFs and files over 64 MB fail the step.

## What a run leaves behind

Every run shows on the message it was about, to everyone in the conversation:

- a tag a rule added is a chip under the message (`#review`), and `#review` search finds it;
- a mark says what the rule did in a few words (**Title block read · Tagged #review**, **No text
  layer, title block not read · Tagged #review**, **Read the PDF title block failed**), amber when
  something was not found or not run and red when a step failed; click to open that rule’s run log.

The mark is seen by everyone in the conversation, guests included, so it names only what they can
see there anyway: **People notified** (not who), **Posted in another Space** (not which), **Webhook
sent** (not where), and no reason for a failure. Those are in the run log, for people who may open
the rule. An office-wide rule’s mark shows the rule’s name only to administrators, and its log is
in the Control room. The mark is kept with the message: it stays however many times the rule runs
afterwards, follows a rename, and goes when the rule is removed (a tag the rule added stays).

A step that would use a value that turned out empty is **not run**: “Drawing {{file.title}} rev
{{file.revision}} issued” is not posted for a scan. The run log says which value was empty and why,
the run counts as **Ran, not everything**, the owner is told, and the other steps still run.

A message with no file is not trouble: a step that says `{{file.name}}`, type or size is left out
quietly (“Skipped: no file on this message” in the run log only). The mark does not mention it and
the owner is not told; when that was all the rule had to do, the message gets no mark at all.

After a rename or a removal the hub sends again the 200 (rename) or 500 (removal) messages the rule
marked most recently; older ones show the new name when the conversation is next opened. A message
removed for good takes its marks and tags with it.

Two rules in one conversation (or two office-wide rules) cannot have the same name: the name is how
people tell them apart, so name a rule by what it does.

| Outcome in the run log | Means |
| --- | --- |
| Ran | Every step did its work |
| Ran, not everything | It ran, but a step found nothing (a scanned PDF, a title block with no labels it knows) or was not run because a value it uses was empty; the reason is given |
| Skipped | The trigger matched and a condition did not hold; the log says which. Nothing was done. At most five a minute are logged, the last ten are kept (apart from the 50 runs that did something), and what happens in a conversation the rule does not watch is not logged at all |
| Failed | A step failed; the reason is given and the steps after it did not run |
| Held back | Over 30 runs in a minute |

When a run fails or finds nothing, the rule’s owner gets a Direct message from the system bot with
the step, the reason and a link to the message. Each kind of trouble (the step and what went wrong,
whatever the file) is told once in ten minutes: twenty scans in a row are one message.

Apps from before these outcomes existed are sent **Ran** for “Ran, not everything” and **Held back**
for “Skipped”, which they know; the real outcome rides beside it for apps that do.

## What cannot be saved

A rule is refused, in the panel and on the hub, while a part is incomplete (no tag, nobody to
notify, an empty message, no words, no address) or the rule could not work: a step uses a
`{{value}}` that no earlier step gives (`{{file.title}}` with no **Read the PDF title block**
before it, or one that comes later), or **Read the PDF title block** in a rule that only sees
`.dwg` files. The panel lists what to fix, part by part, and Save says why it is off. Warnings do
not stop a save: a rule for every file type, a title block nobody uses, the same tag twice. A rule
saved before these checks keeps running as it was, but cannot be turned on again until fixed.

## Webhooks

**Call a webhook** sends a POST to the address. With an empty body it sends everything as JSON:

```json
{
  "rule": { "id": "…", "name": "PDF review" },
  "event": "message.new",
  "summary": "Priya Raman shared GA-101.pdf in Design",
  "conversation": { "id": "…", "name": "Design" },
  "message": { "id": "…", "text": "…", "link": "dexconnect://message/…/…" },
  "author": { "id": "…", "name": "Priya Raman", "account": "dex\\priya" },
  "actor": { "id": "…", "name": "Priya Raman", "account": "dex\\priya" },
  "variables": { "file.title": "GENERAL ARRANGEMENT", "file.revision": "C" }
}
```

A body of your own can use `{{values}}`; when it starts with `{` or `[`, values are escaped so the
body stays valid JSON and it is sent as `application/json`, otherwise as plain text. Each call
carries `X-Dex-Rule: <rule id>`. Calls time out after 8 seconds, bodies are up to 16 KB and only
the first 64 KB of a reply is read. A reply outside 200–299 fails the step.

Calls are guarded so a rule cannot reach places it should not:

- only `http://` and `https://`, never with a user name or password in the address;
- every address the name resolves to is checked, and the connection goes to the checked address;
- **addresses on the office network** (10.x, 172.16–31.x, 192.168.x, 100.64–127.x, this PC,
  `localhost`, `.local`) are refused until an administrator ticks **Control room → Automations →
  Webhooks may call the office network**; office servers may then use their own certificates;
- link-local and cloud metadata addresses (169.254.x, `fe80::`), multicast and other special
  ranges are always refused;
- redirects (up to 3) are checked the same way.

## Limits and safety

- A rule runs at most **30 times a minute**; past that, events are let go and the run log says so
  once a minute.
- Nothing a rule posts, and nothing the system bot says, starts a rule again.
- Up to 6 conditions and 8 steps per rule; up to 50 rules per conversation and 100 office-wide.
- A rule is saved with a revision number. If someone saved a newer revision while you were editing,
  your save is refused and the panel offers theirs.

## Test runs

**Test run** shows what a rule would do without doing it: pick a recent message in the conversation
(a real PDF is read, so you see the title and revision it would find) or give made-up details (a
file name, message text, a reaction or a choice; a typed file name has no file behind it, so the
title-block step says “Not read” and the steps that use its values say so instead of showing
invented ones). It says whether the rule would run, why not if
it would not, what each step would do, and the values the steps would see. Nothing is sent, posted,
tagged or called.

## Describe a rule in your own words

Type what should happen, for example:

> When someone uploads a PDF in the design channel, extract its title and revision, then notify
> the document review group.

and **Draft the rule**. The app proposes a rule and draws it; nothing runs until you check it and
choose **Approve and turn on**.

How the draft is made, all on your PC:

1. The words are split into a trigger (“when…”, “if…”, “whenever…”, “as soon as…”), conditions
   (“only…”, “during office hours”, “but only PDFs named like …”) and steps (“then…”, “and notify…”),
   in the order written.
2. Each part is ranked against the kinds of triggers, conditions and steps by keyword cues and by a
   small sentence model, **all-MiniLM-L6-v2** (quantized, 23 MB), which runs in a background worker
   on the ONNX runtime’s WebAssembly build. The model ships with the desktop app and loads the first
   time you use the box; nothing is sent anywhere. Three minutes after its last use it is unloaded
   (it holds about 140 MB) and loads again in under a second. The Android and iPhone apps draft
   with the keyword cues alone.
3. The details are found and resolved against your office: Spaces (“the design channel” → Design),
   people (“Ravi”, “@priya”, “me”) and groups (“the document review group”), file types, reactions
   (“a thumbs up”, ✅, `:approved:`), quoted words and `/patterns/`, times (“office hours”,
   “weekends”, “between 9 and 6 on weekdays”, “after 7pm”), due times (“in 2 hours”, “tomorrow”),
   #tags and web addresses.

Each box shows how sure the draft is. Parts it is unsure of, or could not fill (a Space or group
that does not exist, a missing reaction or address), get an amber revision cloud and a note saying
what to fill in; the rule cannot be approved until the missing parts are filled. If the model cannot load on a PC,
drafting carries on with the keyword cues alone and says so.

## For developers

- Rule format, checks and helpers: `packages/core/src/flows.ts` (operations `flow.list`,
  `flow.save`, `flow.enable`, `flow.delete`, `flow.runs`, `flow.test`, `admin.flows.settings`;
  events `flow.updated`, `flow.removed`, `flow.ran`).
- The drafter: `packages/core/src/flow-describe.ts` (`draftFlow(text, context, ranker?)`).
- The engine: `apps/hub/src/flows.ts`; PDF reading: `apps/hub/src/pdf.ts`; guarded calls:
  `apps/hub/src/safe-fetch.ts`. Messaging reports new messages, reactions and confirmed responses
  through `Messaging.observe`.
- The panel: `apps/desktop/src/renderer/flows/`; the model is copied into the app by
  `flowModelAssets` in `apps/desktop/vite.config.ts` from `apps/desktop/assets/models/all-MiniLM-L6-v2`.
