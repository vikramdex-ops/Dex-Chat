# Day sheets into Dexterity One's daily log (feature I2)

**Decided (owner, 4 December 2026): Dexterity One's daily log is the master record.** Nib's day sheet is the quick
way to fill it. When someone sends their wrap-up to Nib, the hub writes the day's items into that person's daily
log in One; when they change a sent day, the same lines in One are updated. Nothing is typed twice.

## What people see

- **On each item of the day sheet**, after sending, a chip says where it stands in One:
  - `ONE · WAITING`: goes in a moment (or when One is back);
  - `IN ONE`: in the daily log under a One job;
  - `IN ONE · NO JOB`: in the daily log without a job, because the project is not a One job number. Choose the
    job in One;
  - `CHANGED IN ONE`: someone changed the line in One. One's version stays, and changes in Nib no longer reach it;
  - `NOT IN ONE`: One did not take the day, for example when nobody in One has the person's email. An
    administrator sees the reason in the Control room.
- **In the wrap-up**, lines already in the day's log in One (typed there, not sent from Nib) are listed as
  "already in your daily log", so they are not added again.
- **Each person can turn it off** with the switch in the wrap-up ("Also put my sheet in my daily log in Dexterity
  One"). With it off, nothing goes to One; the day sheet still reaches the leads as before.
- **Leads and management** see day sheets exactly as before. The sheet reaches the leads whatever One does.

## Set-up (once)

1. In **Dexterity One**: Settings ▸ Integrations ▸ Dexterity Connect ▸ **Day sheets from Connect** ▸ Make token.
   One shows its settings once: `{"one": {"url", "fingerprint", "token"}}`. "Link in emails" must be One's https
   address, and One must have its certificate.
2. In **Connect**: Control room ▸ Integrations ▸ **Dexterity One** ▸ paste ▸ Save ▸ Test.
3. Each person's **email in the Directory** must be their One sign-in email. That is how One finds them.

**Stop** (either side) ends it: in One the token is withdrawn at once; in Connect the settings and anything
waiting are removed.

## How it works

- **Sending.** The hub queues the day when a sheet is sent or changed after sending (`Nib.afterSent`). It sends a
  few seconds later, staggered per person by up to 20 s, so 40 wrap-ups at 18:00 do not reach One at once. It is one
  call per person per day: `POST <url>/api/connect/dlog/write` with
  `{email, day, entries: [{ref, job, task, description, planned, actual}]}`.
  - `ref` is `nib:<item id>`.
  - `job` is the item's project.
  - `task` is the activity.
  - `planned` and `actual` are the quantity's total and done; none for a percentage.
  - `description` holds the quantity in words, the state, who gave the work, and the note.
- **One's answer**, per line: `created`, `updated`, or `changed` (edited in One since, so it is kept), and
  `unassigned` when the job did not match.
  - One matches a job number while ignoring case, spaces and dashes, and only when exactly one job matches.
  - One upserts by `ref`, so a retry or an edit never makes a second line.
- **Reading.** `POST <url>/api/connect/dlog/read` with `{email, day}` returns the day's lines. The wrap-up lists
  those not sent from Nib.
- **One away** (no answer, or a 5xx): the day waits.
  - It is retried after 1, 5, 15 and 30 minutes, then hourly, and given up after 7 days.
  - The other waiting days wait too, rather than each failing on its own.
  - **Send now** in the Control room retries everything at once.
- **One refuses a day** (a 4xx other than a refused token, such as an unknown email): the day is not retried. The
  items show `NOT IN ONE`, and the Control room lists it with One's reason. A refused token is retried like One
  being away, and the Control room shows it.
- **Trust.**
  - One is reached over https and trusted only by the SHA-256 of its certificate, checked before the token is
    sent.
  - The token is sealed on the hub (AES-256-GCM, `one.key` in the data folder), never logged and never sent to
    anyone's PC.
  - One keeps only the token's SHA-256.
- **Not sent:** leave days (a day on leave cannot be sent), days of people who turned it off, and people with no
  email in the Directory.
- **Data.** Hub:
  - `one_queue (user_id, date, due_at, first_at, tries, failed, error)`;
  - `nib_items.one_state` and `nib_items.one_entry_id`;
  - `nib_prefs.one_off`;
  - meta keys `one_url`, `one_fp`, `one_token` (sealed) and `one_last_test`.

  One: `dlog.ext_ref` and `dlog.ext_sig` (see One's HANDOVER, 4 Dec 2026).
- **Ops:**
  - `nib.one.today` and `nib.one.link {on}` (each person);
  - `admin.one.get`, `admin.one.set {settings | clear}`, `admin.one.test` and `admin.one.send` (administrators).
  - Event: `admin.one`.

## Limits

- **A deleted item stays in One.** Removing an item from a sent day does not remove its line from One's daily
  log; delete it in One.
- **Unmatched jobs in One.** There is no "choose job" step in Nib yet: an item whose project is not a One job
  number lands in One without a job, to be fixed there.
- **Older apps.** They show no chips and no switch, but the hub still sends their days.

## The bridge: One's day in Nib (10 December 2026)

Dexterity One is the record for attendance, leave, permissions, tasks and task timers. Nib shows them and carries
requests to One; it keeps no copy. Nothing new is set up: the bridge uses the same settings and token as above, and
finds a person by the same Directory email.

- **Reading.** `POST <url>/api/connect/person/read` with `{email, day}` answers the day: `working`, `holiday`,
  `on_leave`, `attendance {first_in, last_out, flags, late_min, status}`, `permissions`, `perms_left`, `leaves`,
  `leave_types`, `tasks [{id, name, job, status, due, assigned_by, done, minutes_today, running_since}]` and `timer`.
  The hub asks when a person's Nib is on screen (the tray, the wrap-up, the Pulse card), every five minutes and when
  the window comes back. Two devices of one person within 30 seconds share one read.
- **What this One offers.** The hub asks `POST <url>/api/connect/hello`, answered `{bridge, decide,
  perm_max_min}` (`bridge` 2 is this version). A One from before the bridge has no such path and refuses it like
  any unknown one (401 "login required"); the hub then checks the token on the day-sheet read, which every One
  has. Token refused there: the token is wrong. Answered: an older One (`bridge` 0), asked for nothing more than
  day sheets. Kept ten minutes (two for an older One, so an update is noticed without anyone doing anything).
- **Who a person is.** The Directory email, and only while no other member has the same one. An email two
  members share names nobody: neither reads the day, asks, cancels nor decides, and both are told why.
- **Who did it.** Every request, decision and cancellation carries `actor` (the Connect name and account); One
  writes it into its audit line.
- **One away, or older than the bridge:** the box says so and shows nothing from One. An older reading is never
  shown as current. Every reading carries the time it was read.
- **Times.** One's times are the office's wall clock, with no zone. The hub (in the office) turns the running
  timer's start into a moment (`timer.sinceAt`), so an app in another time zone counts the minutes rightly.
- **Attendance.** When One has flagged today (late, no punch, left early, no out-punch) and nothing answers the
  flag yet, the tray shows what One wants, with **Ask for a permission** and **Apply for leave**. Once One has the
  request (not rejected), or the day is excused, or the person is on approved leave, the ask is gone.
- **Asking.** `POST <url>/api/connect/permission/apply` `{email, kind, day, reason, minutes}` (minutes are needed
  for leaving early, where One has no punch to work them out from; the form asks for them) and
  `POST <url>/api/connect/leave/apply` `{email, type, from_date, to_date, half, reason}` make the request in One as
  that person. One applies its own rules (quota, the 60-minute limit, clashes, a reason for sick leave), tells its
  own approvers and writes its audit line; a refusal is shown in One's words.
- **Tasks and the timer.** The tray lists the person's open tasks and those finished today, who gave them, the due
  date and the minutes on the timer today; a green dot and one line show a running timer (also on the Pulse card).
  Nothing here starts, stops or completes a task.
- **The day sheet starts from One.** Each task the person finished today, booked time on today or has running
  is put on today's sheet (source `one`, done or going as One has it, the giver as One names them) on every office
  read, until the sheet is sent. Open tasks nobody touched today are not added; the wrap-up lists them as still
  open in One. A task the person takes off the sheet stays off for that day. These items are never sent back to
  One's daily log; only what the person added by hand is. A sent sheet and a day on leave are left alone.
- **Notices from One.** One also sends its attendance and timer news (late arrival, no punch, loss of pay, requests
  to approve, timer stopped, time nearly up, no task running) through Nib, as tool notices
  ([`TOOL-NOTICES.md`](TOOL-NOTICES.md)); each is keyed by the news and the day, so it arrives once.
- **Ops:** `nib.one.day`, `nib.one.leave`, `nib.one.permission`, `nib.one.decide`, `nib.one.cancel`,
  `nib.one.office`. Tests: `apps/hub/test/onebridge.test.ts`, `apps/hub/test/onesync.test.ts`.

### Leave: one record, in One

With One connected, leave is asked for, approved and cancelled in One, from either app. Nib's leave note (away
status, calendar block, leads told, cover and handover) follows One's leave; it is never a second record.

- **The office read.** `POST <url>/api/connect/office/read` `{day}` answers `people [{email, first_in, last_out,
  flags, leave, site, tasks_open, tasks_done, minutes, running}]` and `leaves [{id, email, type, from_date, to_date,
  half, status}]` for leave ending today or later (no reasons); each person also has `tasks [{id, name, job, done,
  minutes, running, assigned_by}]`. The hub reads it every two minutes, and at once after anything asked, decided
  or cancelled from Connect. One read at a time.
- **Used whole or not at all.** The answer must name the day asked for and carry a `people` list and a `leaves`
  list in which every row has its number, email, dates and status. Anything else is refused: nothing is made,
  moved or taken off, and the views say One's answer could not be used.
- **The first read links silently.** An office that already has leave in One gets its notes (status, calendar) on
  the first read without a message to anyone. Only leave approved after that is told.
- **Approved in One -> one leave note.** Each approved leave gets one note, keyed by One's leave number
  (`one_leaves`), so reading again does nothing. A note the person had already made for exactly those days is
  linked, not doubled; a note that only overlaps is another leave and is left alone, unlinked. A leave that began
  before today is noted from today. Types: Casual -> annual, Sick -> sick,
  Comp-off -> comp, a half day -> half (first/second). The person hears from One's own notice; Nib adds none. The
  leads and spaces get Nib's leave card, once.
- **Asked in Nib.** The leave form (and the Leave note flow's "Mark me away") makes the request in One and notes
  nothing yet. What the person chose (cover, handover, who to tell) waits with the request's number
  (`one_leave_plans`) and is used when One approves; it is dropped if One rejects or the request is withdrawn.
  A leave approved without having been asked here uses the form's defaults: the suggested leads are told, no
  spaces, reminders moved, no cover.
- **Changed or gone in One.** New dates: the note moves, keeping cover and handover. Cancelled, or no longer
  approved: the note comes off (status, calendar, day sheets). One's own notice tells the person.
- **A read that fails changes nothing.** No note is made or taken off unless One answered.
- **Cancelling in Connect** goes to One first (`leave/cancel` `{email, id}`). One decides who may: the person
  before the final decision, the management any time. If One refuses, the note stays and One's words are shown.
- **Someone One does not know** (no person with that email), **or an older One:** Nib's own leave note, as
  without One. One unreachable: nothing is made, and the person is told. Two members sharing one email are matched
  to nobody.
- **Older desktop apps.** An app from before this cannot show "asked, not yet approved" and has no reason field,
  so its leave request is refused with words it shows as an error (update, or apply in One). The new app sends
  `viaOne`. Guests and bots are refused as everywhere in Nib.
- **Approving.** `person/read` also answers `approvals`: what waits for this person under One's own rules. Nib
  shows them with Approve and Reject; `leave/decide` and `permission/decide` `{email, id, action, note}` decide in
  One as that person. **This is off in One until an administrator switches it on** (Dexterity One, Connect
  settings, "Approving from Connect"): while off, One refuses approve and reject from Connect and cancelling
  someone else's leave, Nib shows the requests with "Decide it in Dexterity One" and no buttons. A person's own
  pending request can always be withdrawn. Decided in One meanwhile: One refuses ("this request is not waiting for you") and nothing
  changes. One's own notice remains the alert; the hub sends none of its own.

### The register, a lead's card and who's in

- The management's register and each lead's card carry One's line per person: in-time (or on leave, on site, no
  punch), tasks done and open, time booked today and the running task, with the time One was read, and under it
  the tasks by name (done, running or open, with today's minutes), as read in the last two minutes. A punch in One
  counts as "in" on the register even when the day was not started in Connect.
- A read older than ten minutes, a failed last read, or another day's register shows why and nothing of One's.
- Who's in adds people One has punched in, on site or on leave whom Connect does not already show so. States only:
  punch times go to the management and leads, not to the whole office.
