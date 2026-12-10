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
3. Nothing per person: someone whose **email in the Directory** is their One email (and nobody else's in either app)
   is linked by it; anyone else links once from Nib by signing in to Dexterity One ("Who a person is", below).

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
requests to One; it keeps no copy. Nothing new is set up by an administrator: the bridge uses the same settings and
token as above. Each person is linked once to their own One employee record (see "Who a person is").

**Release order: One's scheduler fix (Dexterity One PR 7), then Dexterity One with the bridge, then the hub.** Without
the scheduler fix One can stall 8 to 20 seconds while the hub waits 8, so reads would time out now and then. One's
new paths are additive, so an older hub keeps working against a new One. A new hub against an older One works too:
it finds `bridge` below 3, asks One for nothing but day sheets, and Nib's own leave note works as it did before the
bridge.

**Rolling back.** What One offers is kept ten minutes (two for an older One), but a One put back to an older build
is noticed at the hub's next call, not after ten minutes: any 401 on a bridge path makes the hub ask One afresh
what it offers. Older: the box says One is older than the bridge, leave is noted in Connect, day sheets go by email
again within a minute, and nobody is told to make a new token. Only a token One really refuses is called refused.
A day sheet refused because the older One does not know the linked number is sent again, not marked failed.

**The token.** The one token is an administrator's secret with office-wide reach: its holder can link any employee
whose email is unique in One (`link/find`) and then act as them by number. Both calls are audited in One ("linked
via Connect", "... via Connect"). It is kept sealed on the hub and never sent to anyone's PC.

**The hub's clock.** One's times carry no zone. The hub turns them into moments in its own time zone, so the hub
must run in the office's time zone (it does: it is the office server).

**Day sheets by email** remain only for a One older than the bridge, and in One for hubs older than this one. One
refuses that path unless the email names exactly one active associate. It is to be removed once no older hub or
One is in use. A hub that has just started asks One what it offers before sending any day sheet; a linked person's
lines never go by email to a One that has the bridge.

- **Reading.** `POST <url>/api/connect/person/read` with `{uid, day}` answers the day: `working`, `holiday`,
  `on_leave`, `attendance {first_in, last_out, flags, late_min, status, required_out}`, `permissions`, `perms_left`,
  `leaves`, `leave_types`, `tasks [{id, name, job, status, due, assigned_by, done, minutes_today, running_since}]`
  and `timer`. The hub asks when a person's Nib is on screen (the tray, the wrap-up, the Pulse card), every five
  minutes and when the window comes back. Two devices of one person within 30 seconds share one read.
- **What this One offers.** The hub asks `POST <url>/api/connect/hello`, answered `{bridge, office,
  perm_max_min, refs}` (`refs` true: One answers a repeated request name with the request it made; `bridge` 3 is this version; 1 and 2 were never released). `office` is One's own name for its
  database, made once. A One from before the bridge has no such path and refuses it like any unknown one (401
  "login required"); the hub then checks the token on the day-sheet read, which every One has. Token refused
  there: the token is wrong. Answered: an older One (`bridge` 0), asked for nothing more than day sheets, and
  never reported as a refused token. Kept ten minutes (two for an older One, so an update is noticed without
  anyone doing anything).
- **Who a person is.** One's employee record is the identity. Each Connect member is linked to exactly one One
  employee number (`one_links` on the hub, `connect_links` in One), and every read and write goes by that number;
  the hub cannot ask in the name of an email, and One refuses a number that is not linked.
  - *By email, automatically:* when the Directory email names exactly one member in Connect and
    `POST <url>/api/connect/link/find` `{email}` finds exactly one active employee with it in One. Asked once per
    person and email, again after an hour.
  - *Otherwise, by signing in once:* the box shows **Link your Dexterity One account**; the person gives their One
    email and password, the hub passes them to `link/verify`, and One checks them under its own rules (its limit
    on wrong tries; a temporary password must be changed in One first). The hub keeps the employee number only. It
    never stores, logs or reads a One password.
  - One employee is linked to one member only. Changing a Directory email afterwards moves nothing. Signing in to
    another One account replaces the person's own link: notes that followed the old account's leave stay, unlinked,
    and the new account starts from a silent baseline.
  - Not linked: nothing of anyone's is read or done, and Nib's own leave note still works.
- **The same One.** The hub remembers the `office` it was first linked to. If the server at the address answers
  with another one (a rebuilt or restored database, whose numbers mean other people), nothing is read or changed
  and the Control room says so; an administrator confirms with **This is our Dexterity One now**, which drops every
  link (they are made again by email or sign-in) and leaves all leave notes in place.
- **Who did it.** Every request, decision and cancellation carries `actor` (the Connect name and account); One
  writes it into its audit line.
- **One away, or older than the bridge:** the box says so and shows nothing from One. An older reading is never
  shown as current. Every reading carries the time it was read.
- **Times.** One's times are the office's wall clock, with no zone. The hub (in the office) turns the running
  timer's start into a moment (`timer.sinceAt`), so an app in another time zone counts the minutes rightly.
- **Attendance.** When One has flagged today (late, no punch, left early, no out-punch) and nothing answers the
  flag yet, the tray shows what One wants, with **Ask for a permission** and **Apply for leave**. Once One has the
  request (not rejected), or the day is excused, or the person is on approved leave, the ask is gone.
- **Asking.** `POST <url>/api/connect/permission/apply` `{uid, kind, day, reason, minutes}` and
  `POST <url>/api/connect/leave/apply` `{uid, type, from_date, to_date, half, reason, ref}` (`ref`: the hub's own name for this request, sent only to a One whose `hello` says `refs`; asking again under it never makes a second leave) make the request in One as
  that person. One applies its own rules (quota, clashes, a reason for sick leave), tells its own approvers and
  writes its audit line ("... via Connect", with the acting person); a refusal is shown in One's words.
- **Permissions.** One has two kinds, late arrival and leaving early (there is no mid-day kind). The form asks the
  kind, the day, the reason, and the minutes, or for leaving early the time of leaving, from which the minutes are
  worked out against the end of the person's day as One gives it (`required_out`). The hub checks before sending
  what One would refuse anyway: late or early, a reason, a day within seven days of today, 1 to `perm_max_min`
  minutes (needed for leaving early, and for a late arrival One has no punch for). Everything else is One's: already
  asked, the month's limit, a holiday. One has no rule about office hours or about a permission on a day of leave
  or half-day leave, so none is applied here. Asking past the month's limit, or for more minutes than a permission
  covers, makes One record a loss-of-pay notice; the form says so before sending.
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
- **Guests, clients and bots** have none of this: every `nib.one.*` op and Nib's leave ops are refused on the hub,
  with One connected or not.
- **Ops:** `nib.one.day`, `nib.one.signin`, `nib.one.leave`, `nib.one.permission`, `nib.one.decide`,
  `nib.one.cancel`, `nib.one.office`; for administrators `admin.one.release`, `admin.one.adopt`. Tests: `apps/hub/test/onebridge.test.ts`, `apps/hub/test/onesync.test.ts`.

### Leave: one record, in One

With One connected, leave is asked for, approved and cancelled in One, from either app. Nib's leave note (away
status, calendar block, leads told, cover and handover) follows One's leave; it is never a second record.

- **The office read.** `POST <url>/api/connect/office/read` `{day, linked: [leave numbers]}` answers `office`,
  `people [{uid, first_in, last_out, flags, leave, site, tasks_open, tasks_done, minutes, running, tasks}]` (linked
  people only), `leaves [{id, uid, type, from_date, to_date, half, status}]` for leave ending today or later (no
  reasons), and `gone`: those of the `linked` numbers One has a record of having taken off (One deletes a cancelled
  leave; a trigger keeps the number). The hub reads it every two minutes, and at once after anything asked, decided
  or cancelled from Connect. One read at a time.
- **Used whole or not at all.** The answer must name the day asked for and the office the hub knows, carry the
  three lists, and every row must be whole (number, employee number, dates, status); `gone` may only name numbers
  the hub asked about; where people are linked the people list may not be empty. Anything else, a timeout, a 5xx
  or a refused token: nothing is made, moved or taken off, and the views say One could not be read.
- **A note comes off only on One's word about that leave.** One lists it as no longer approved, or names its
  number in `gone`. A leave merely missing from an answer changes nothing.
- **Too many at once are held.** If one read would take off more than 3 notes and more than a quarter of the notes
  that follow One, nothing is taken off; the administrators are told once (a line from Nib, and the Control room),
  and one of them lets exactly those through after checking in One. If One shows the leaves again, the hold ends
  by itself.
- **Reversible.** What the person chose stays with the leave's number for a week after a note is taken off: if One
  shows the leave as approved again, the note is back as it was.
- **Each person starts from a silent baseline.** The first read after a person is linked (all at once, in phases,
  or after linking to another account) gives their existing leave its notes (status, calendar) without a message
  to anyone. Only leave approved after that is told. The baseline is kept in the database, so a hub restart or
  signing in again tells nobody anything twice.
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
- **Changed in One.** New dates: the note moves, keeping cover and handover. One's own notice tells the person.
- **Cancelling in Connect** goes to One first (`leave/cancel` `{uid, id}`). One decides who may: the person
  before the final decision, the management any time. If One refuses, the note stays and One's words are shown.
- **Leave always works.** Not linked to One, an older One, One not reachable, or One not taking the hub's token:
  the leave is noted in Connect as without One, and the answer says it is in Connect only and to apply in One too.
  When the same days are later approved in One, that note is linked, not doubled. One refusing by its own rule:
  nothing is made, and One's words are shown.
- **One answers too late.** A leave request One did not confirm within 8 seconds may have been taken all the same, so
  nothing is concluded: the person is told it was sent and is being confirmed. Each request carries its own name (`ref`);
  the hub asks again under that name and One answers a repeat with the request it already made, never a second one.
  One has it: it goes on as any request. One refuses it: the person is told in One's words, nothing stays noted. No
  word for ten minutes: the person is noted away in Connect only, and that note comes off if One later shows the request
  rejected or taken off. Given up after a week (`one_leave_asks`). The request is on record before it is sent, so a hub
  restart or a second press meanwhile changes nothing; it is never dropped without the person being told where it stands.
  One not taking the hub's token keeps it waiting. A One without `refs`: a late answer is noted in Connect as before.
- **The same for every request.** Permission requests (`permission/apply`) and leave asked on One's own form
  (`nib.one.leave`) go the same way, through the same record (`one_leave_asks.what`): named, on record before they are
  sent, asked again under the same name. The form answers "Dexterity One has not answered yet ... sent and is being
  confirmed ... do not send it again" (Nib keeps that line), a second press for the same day and kind (or overlapping
  days) is refused meanwhile, and Nib says what became of it. These never get a note in Connect, whatever the wait.
- **A connection lost after the request went out** is no answer, exactly like a late one: One may hold the request, so
  the record is kept and asked again. Only a One that was never reached (nothing listening) is "One away", noted in
  Connect at once.
- **A refusal on asking again is checked before it is believed.** The repeat may collide with the very request One made
  the first time. The hub reads the person's requests in One (`person/read`): the request is listed -> it is taken as
  made. Not listed, and the refusal is a 409 or an overlap ("already ..."): unresolved, the person is told to check in
  One and a note made here stays. One could not be read: it waits. Only One's own rule with no such request listed is
  told as "not taken" (and only then does a note made here come off).
- **Cancelling the ten-minute Connect note** is kept with the request (`cancelled`), and the person is told One has
  still to answer. When One answers with the request's number, it is cancelled in One too (`leave/cancel`, as the
  person) and they are told; if One will not cancel it (decided already), they are told that it stands in One. One
  away: tried again at each read, for a week. If One already had the number, cancelling goes to One first, as for any
  leave. Only a number One answers under the request's own name is cancelled there: a request merely found in One's
  list for the same days (it may be one the person made in One themselves) is left as it is, and the person is told.
  A listed request counts as "the request" only with the same type and days, and not when One shows it as rejected,
  cancelled or withdrawn.
- **A withdrawn token and waiting day sheets.** The run stops at the first refused day; all waiting days back off
  together. One refused call a run, not one set for each day. One person's refusal in One's words backs off that
  day alone.
- **A refused token is told to the administrators.** When the office read finds that One really refuses the token (not
  an older One, not One away), each owner and administrator gets one line from Nib saying what stops and where to make
  a new token. Once per refusal: again only after One has taken the token in between.
- **Older desktop apps.** An app from before this cannot show "asked, not yet approved" and has no reason field,
  so its leave request is refused with words it shows as an error (update, or apply in One). The new app sends
  `viaOne`. Guests and bots are refused as everywhere in Nib.
- **Approving.** `person/read` also answers `approvals`: what waits for this person under One's own rules (who
  leads whom, who gives the final approval). Nib shows them with Approve and Reject; `leave/decide` and
  `permission/decide` `{uid, id, action, note}` decide in One as that linked person, and One's own gates say
  whether they may. There is no switch and no extra set-up; the earlier "Approving from Connect" switch is gone.
  Decided in One meanwhile: One refuses ("this request is not waiting for you") and nothing changes. One's own
  notice remains the alert; the hub sends none of its own.

### The register, a lead's card and who's in

- The management's register and each lead's card carry One's line per person: in-time (or on leave, on site, no
  punch), tasks done and open, time booked today and the running task, with the time One was read, and under it
  the tasks by name (done, running or open, with today's minutes), as read in the last two minutes. A punch in One
  counts as "in" on the register even when the day was not started in Connect.
- A read older than ten minutes, a failed last read, or another day's register shows why and nothing of One's.
- Who's in adds people One has punched in, on site or on leave whom Connect does not already show so. States only:
  punch times go to the management and leads, not to the whole office.
