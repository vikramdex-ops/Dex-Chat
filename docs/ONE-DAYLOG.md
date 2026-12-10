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
- **One away, or older than the bridge:** the box says so and shows nothing from One. An older reading is never
  shown as current. Every reading carries the time it was read.
- **Attendance.** When One has flagged today (late, no punch, left early, no out-punch) and nothing answers the
  flag yet, the tray shows what One wants, with **Ask for a permission** and **Apply for leave**. Once One has the
  request (not rejected), or the day is excused, or the person is on approved leave, the ask is gone.
- **Asking.** `POST <url>/api/connect/permission/apply` `{email, kind, day, reason}` and
  `POST <url>/api/connect/leave/apply` `{email, type, from_date, to_date, half, reason}` make the request in One as
  that person. One applies its own rules (quota, the 60-minute limit, clashes, a reason for sick leave), tells its
  own approvers and writes its audit line; a refusal is shown in One's words. Approving stays in One.
- **Tasks and the timer.** The tray lists the person's open tasks and those finished today, who gave them, the due
  date and the minutes on the timer today; a green dot and one line show a running timer (also on the Pulse card).
  Nothing here starts, stops or completes a task.
- **Wrap-up.** One's tasks are listed as the day's record ("They are in One already; add only other work below").
  They are not copied into the day sheet, so they are not sent back to One as daily-log lines.
- **Notices from One.** One also sends its attendance and timer news (late arrival, no punch, loss of pay, requests
  to approve, timer stopped, time nearly up, no task running) through Nib, as tool notices
  ([`TOOL-NOTICES.md`](TOOL-NOTICES.md)); each is keyed by the news and the day, so it arrives once.
- **Ops:** `nib.one.day`, `nib.one.leave`, `nib.one.permission`. Tests: `apps/hub/test/onebridge.test.ts`.
- **Not done here:** Nib's leave note (who covers, handover) is still written separately from One's leave request;
  leads approve in One, not in Connect; who's in does not read One's punches.
