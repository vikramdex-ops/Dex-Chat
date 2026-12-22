# Meetings and webinars inside Dexterity Connect

A plan for the full meeting suite, the meeting and webinar features of products like Zoho Meeting,
built into Dexterity Connect and drawn in its own design language. People should never need a second
app to meet a colleague, a site or a client.

Sources for the feature survey: Zoho Meeting's features and plan-comparison pages and Zoho Webinar's
product pages (November 2026). AI features (generated keynotes, transcripts) are out of scope, as for
the rest of the app.

## Principles

- **One place.** A meeting is a Room with a schedule, a link, a lobby and host controls. It lives in
  its conversation, on the Calendar and on a new **Meet** lens. There is no separate meetings app.
- **Snappy.** The meeting screen loads only when a meeting starts (code split). Video tiles are
  virtualised past 25 people. Speaker detection runs on the audio thread at 10 Hz, never per frame.
  Nothing is polled faster than once a second. Targets: join in under 1.5 s on the office network,
  first remote frame in under 2 s, and under 15% CPU for a 6-person gallery on an office PC.
- **Our look.** The Room is a drawing sheet. Its controls sit in the title block, people are tiles
  with zone captions, and the speaker's name gets a highlighter stroke. Every new panel uses the same
  vocabulary: sheet tabs, ruled cells and mono captions.
- **Works where people are.** In the office, media goes PC to PC, or through the hub's relay for
  more than 8 people. From outside it goes through TURN. Guests without the app join from a browser
  through the office gateway.

## Feature map

| Area | Feature | Today | Plan |
| --- | --- | --- | --- |
| Meetings | HD audio, video, screen and app sharing | ✅ Rooms | Simulcast layers on the relay so slow PCs get lighter video |
| | Instant meeting with a link to share | ✅ **M1**: every Room is held under a meeting with a nine-digit ID (482-913-207) and a `dexconnect://meet/ID` link; instant meetings get a private Space of their own; ✅ **M2**: a guest link for browsers; ✅ **Dexterity Meet**: a clean address on the office's meeting site (`https://dexterity-meet.pages.dev/482-913-207`, a name the host chose such as `…/p12-design-review`, or a personal room `…/vikram`), passcode after `#` ([DEXTERITY-MEET.md](DEXTERITY-MEET.md)) | |
| | Scheduled meetings, invitations, RSVP, reminders | ✅ Calendar; ✅ **M1**: a Calendar event held as a call is a meeting with its own ID, lobby and co-hosts (the organiser hosts); ✅ **M2**: passcodes for guest links, invitations as text or `.ics` (one VEVENT, UTC, the organiser, the link and passcode); ✅ **Dexterity Meet**: the event dialog sets the meeting's page (name, show the title, lobby, a note for afterwards); rescheduling moves the page, cancelling shows it; one UID per meeting; the calendar feed carries the clean link without the passcode; **Zoho Calendar sync** copies each person's meetings (organised or Going) into their own Zoho calendar with the same clean link, and shows their Zoho events here as busy time ([ZOHO-CALENDAR.md](ZOHO-CALENDAR.md)) | |
| | Personal room | ✅ **M1**: each person's standing ID, with its own Space made the first time it is used | |
| | Join before host, lobby, lock meeting | ✅ **M1**: lobby rules, named the same everywhere they are chosen (**Guests and people from outside wait**, **Everyone waits to be let in**, **Only guests from a browser wait**) with admit or deny one or all; lock; join before host | |
| | Co-hosts | ✅ **M1**: the host gives and takes co-host rights; when every host leaves, the longest-present member runs the meeting | |
| | Mute one or all, remove, lower hands | ✅ **M1**: in the People tab and each tile's menu; muting is enforced on the PC, unmuting is "Ask to unmute" (never forced on); removed people wait in the lobby to come back; end for everyone | |
| | Raise hand, emoji reactions | ✅ **M1**: hands queued in order (people table and tile); six reactions float up the sender's tile, rate-limited on the hub | |
| | Gallery, speaker view, pin, spotlight | ✅ **M1**: gallery (numbered sheets past 25 tiles), speaker with a strip, presentation; pin for yourself, spotlight for everyone (host) | |
| | In-meeting chat, files, polls, whiteboard | ✅ **M1**: a panel with sheet tabs on its edge (People, Chat, Polls, Board, Files) on the meeting's conversation; ✅ **threads and recaps**: every meeting has a thread (one per series), the meeting chat with guests saved as said, a Register tab (agenda, action points, decisions), action points from a chat line, the `A` key or any message, and a recap after every meeting (see *Meeting threads, action points and recaps* below) | |
| | Breakout rooms | ✅ **M2**: the host splits people into rooms (drag between columns, pick from a list, or deal out at random) with a timer; a note to every room; visit or move anyone; call everyone back after a 60-second countdown | |
| | Annotation on a shared screen | ✅ **M2**: live pointers on a shared screen: everyone's labelled pointer, highlights that fade after 4 s unless kept, numbered markers with a note, ink that fades; the presenter clears all or turns pointers off, and sees them on their own screen in a click-through window. Also on pictures looked at together and on whiteboards | |
| | Remote control | ✅ IT support sessions (docs/HELP-DESK.md): the requester allows it separately and stops it any time; ✅ **meetings and webinar stages**: the presenter gives control of a shared screen to one person at a time ("Give control" in their person menu, or "Ask for control" answered by the presenter), with the same consent, banner, stop keys (Shift+Esc, Ctrl+Alt+Shift+S), rate limit and blocked chords; the hub passes input only from the person granted, and audits it; a guest in a browser only when the presenter picks them on purpose; a screen shared from a browser is view only | |
| | Virtual backgrounds | ✅ Blur; ✅ **M1**: drafting sheet, blueprint and plain studio drawn in code, and your own picture (kept on the PC) | |
| | Noise suppression | ✅ **M2**: RNNoise (BSD-3-Clause) as an audio worklet on the PC, on by default, switched in the Room's sound menu | |
| | Consent before video | ✅ **M1**: Control room → Policies → Calls: join with the camera off, and ask before turning it on | |
| | Recording, storage, playback, sharing | ✅ **M2**: kept on the hub (resumable chunks, a size limit), a Recordings shelf, a viewer with chapters (who spoke when), shared with the conversation or by a link for the office, retention, audited downloads | |
| | Guests join from a browser (no install) | ✅ **M2**: a join page (name, camera and mic check, lobby); guests always wait to be let in; media PC to browser through TURN; meetings on the relay stay on the office network; ✅ **Dexterity Meet**: a landing page per meeting (title block, countdown or "in progress since", Add to calendar, a device check with speakers and device choice, waiting, lobby, reconnecting, a closing page) on a clean host, the meeting's code loaded only on Join | |
| | Dial-in by phone | — | Out of scope (needs a telephony provider) |
| Webinars | Registration page and form, approval | ✅ **M3**: `https://<gateway>/w/ID` (name, email, the organiser's questions, a honeypot, limits per address); auto or manual approval; each registrant's personal link; registrants in a ruled table (approve, turn away, CSV); invitations and reminders as text, `.ics` and a mail-merge CSV | |
| | Organizer, panelists, attendees | ✅ **M3**: organiser (host, co-hosts) and up to 7 panelists on a PC-to-PC stage with a backstage Space; attendees watch one composed stage, never seen or heard; invited to speak with their consent (app or browser) and brought back | |
| | Q&A with upvotes and answered state | ✅ **M3**: Questions tab, anonymous if allowed, votes, sorted by votes; answered live or in writing; dismiss, pin, show on the stage | |
| | Polls, handouts, raise hand, reactions | ✅ **M3**: polls launched live with results shown or hidden; handouts (up to 12 files) downloaded in the app or the browser; hands queue for the organiser; reactions float up the stage | |
| | Practice session | ✅ **M3**: the stage opens as a practice session; attendees wait on a "starting soon" sheet with a countdown; the organiser clicks Go live | |
| | Live streaming (YouTube and others) | ✅ **M3**: the composed stage, encoded by ffmpeg on the hub PC, sent over RTMP to the address and key entered; health shown (bitrate, frames, dropped frames, state) | |
| | Follow-up (thank-you, recording link), survey | ✅ **M3**: a thank-you with the recording and a survey: in the app for colleagues who watched, as email text for registrants (attended or no-show); the survey in the app or on the gateway | |
| Analytics | Meeting history, durations, attendance | ✅ **M2**: a report per meeting (who joined, when and for how long with rejoins summed, hands, reactions, polls, recordings) and office totals by week, both as CSV | |
| Admin | Departments, co-branding, action log, data retention | ✅ **M2**: meeting settings in the Control room (lobby default, join before host, guest links, largest recording; consent and recording as before); meeting events in the audit log | |
| Security | Encryption, 2FA, lock, consent | ✅ DTLS-SRTP, device keys; ✅ **M1–M2**: lock, lobby, passcodes for guest links (in the link's fragment, limited per address), consent | |

## Building blocks already in place

- **Rooms:** PC-to-PC for up to 8, the hub relay (mediasoup) for up to 50, TURN for people outside.
- **Calendar:** online meetings tied to a conversation, invitations, RSVP and reminders.
- **Recording:** composited on the recorder's PC, with everyone told.
- **Blur:** MediaPipe segmenter, bundled; closed a minute after the last camera using it stops.
- **Polls, forms, whiteboards and notes:** in conversations.
- **The gateway** (Cloudflare Worker) and its encrypted channel to the hub.
- **Lounges:** standing audio Rooms inside a Space ("Piping desk") that people drop into and out of,
  with no ringing; shown on the Switchboard and the Space header with who is in them.
- **A data channel per PC-to-PC link** in every Room, for small messages (pointers, remote control);
  through the hub (`room.data`) on the relay.

## Phases

**M1: meetings people run every day.** Meeting IDs and links, personal rooms, lobby and lock,
co-hosts, host controls, raise hand and reactions, layouts with pin and spotlight, the in-meeting
panel, virtual backgrounds, consent before video, and a **Meet** lens to start, join and schedule
meetings and see upcoming ones and past recordings.

*Delivered (November 2026):* everything above, with the Meet lens listing recent meetings from the
hub's meeting log (who, when, how long); the recordings shelf is M2. The hub keeps meetings in
`apps/hub/src/meetings.ts` and the live rules in `rooms.ts` (`meet.*` and the `room.*` host
controls, tested in `apps/hub/test/meetings.test.ts`). The Room sheet (`rooms/Stage.tsx`), its
panel and lobby (`meet/`) and the Meet lens load only when used. On phones the lens strip already
holds five lenses, so Meet is a card on Pulse. Media is unchanged: PC to PC up to 8, the hub's
relay above that (a Calendar meeting with more than 8 invited opens on the relay). Measured on the
e2e harness (three app instances with fake cameras on one shared Linux machine, software
rendering): about 0.53 s from clicking Join to the first frame of a colleague's camera, and 10 to
20% of one core for the renderer in a three-person gallery with three cameras (median 13%).

**M2: meetings that include the outside.** Guests join from a browser through the gateway. Also:
recordings stored on the hub with playback and sharing, breakout rooms, annotation, stronger noise
suppression, and per-meeting reports.

*Delivered (November 2026)*:

- **Guests from a browser.** A meeting's guest link is now its page on the office's meeting site,
  `https://dexterity-meet.pages.dev/<ID or name>#<passcode>` (Dexterity Meet, below; old
  `https://<gateway>/m/<ID>#<passcode>` links redirect there). The meeting itself
  (`apps/gateway/meet/room.ts`, formerly `guest/page.ts`, built with esbuild) loads on Join:
  the guest's name, a camera and mic check (preview and a ruled level scale), the lobby, then the
  meeting: tiles with zone captions, a shared screen, the meeting chat, a hand and reactions,
  their own screen share, all in the drafting-sheet look with system fonts and nothing loaded from
  elsewhere. The passcode (6–10 characters) stays in the fragment and is sent in the join frame;
  the page then removes it from the address bar. The page's socket reaches the hub as *guest
  frames* on the hub's own gateway connection (`remote.ts`); the hub gives each guest a session of
  its own (`apps/hub/src/meet-guests.ts`) that can only join that meeting: no account, no
  Directory, no conversations, names of the people in the meeting and nothing more, never host
  controls. Guests always wait in the lobby (whatever the lobby rule) and a locked meeting refuses
  them. Wrong passcodes are limited per address twice: 5 in 10 minutes in the Durable Object's
  storage, 10 in 10 minutes on the hub. Hosts turn the link on or off and renew its passcode; the
  office can turn guest links off. Media is WebRTC between the browser and each PC, with the ICE
  servers the hub hands out (Cloudflare TURN when set up), and the Electron app needs nothing new to
  talk to a browser: the same perfect-negotiation signalling, relayed through the gateway.
- **Relay meetings and guests: the decision.** Meetings of more than 8 people run on the hub's
  mediasoup relay, which listens on the office network. A browser on the internet cannot reach
  it: the office opens no ports (the gateway's whole point), and a TURN server on the internet
  cannot reach a private address either, so forwarding guest media through the relay would mean
  exposing the office to the internet. Relay meetings therefore stay on the office network: a
  guest knocking is refused with a plain message, the hosts are told who could not get in and
  why, and the host's guest-link panel warns before anyone is invited (a Calendar meeting with
  more than 8 invited counts). Guests count towards the 8 people of a PC-to-PC meeting. Tested in
  `apps/hub/test/meet-guests.test.ts`.
- **The meeting chat.** People who cannot read a meeting's conversation (browser guests, people
  let in from outside) talk in the *meeting chat*: every Room keeps one in memory on the hub, the
  meeting's breakout rooms share it, and it is gone when the meeting ends. Members see it as
  "Everyone here" beside the conversation in the panel's Chat tab whenever such people are in the
  Room. The conversation's own chat is unchanged (and stays end-to-end encrypted where it was).
- **Invitations.** "Copy invitation", "Download invitation (.ics)" and "Send by email" (a draft in the PC's mail program with the formatted invitation and the .ics attached, `packages/core/src/eml.ts`; `mailto:` where that cannot open) in the Calendar's meeting dialog and the
  Room's host controls: one VEVENT with a stable UID, DTSTART/DTEND in UTC, the organiser (their
  email when the Directory has one), and the guest link with its passcode when it is on
  (`packages/core/src/ics.ts`).
- **Recordings on the hub.** When a recording stops, the PC uploads it over the hub connection in
  512 KB chunks (it works through the gateway too); a dropped connection resumes where the hub got
  to; the office sets the largest size. The recorder follows the Room's 10 Hz speaker detection and
  writes a chapter each time a different person has led the talking for 0.8 s. The Meet lens has a
  Recordings shelf (title, date, length, who recorded it, size) and a viewer with the chapters as a
  schedule and as a strip under the video, and talking time per person. Only the recorder (and
  administrators) can watch until it is shared: with the meeting's conversation, or by a
  `dexconnect://recording/…` link for anyone in the office (not guests); the hub enforces it on
  every download, and every download is in the audit log. Recordings follow the office retention
  (as Space or Direct messages, by their conversation), legal holds keep them, administrators
  delete them (`apps/hub/src/recordings.ts`).
- **Reports.** The hub writes attendance as people come and go (so a report survives a restart):
  for each meeting, who joined, first in and last out, time in the meeting with rejoins summed and
  a second device not counted twice, visits, hands, reactions, the polls asked in its conversation
  while it ran, its recordings and breakouts. The Meet lens's Recent meetings open it; it exports
  as CSV. The Control room's Usage page has meetings by week (count, hours, average size, browser
  guests, recordings), also as CSV (`apps/hub/src/meet-reports.ts`, `packages/core/src/meet-csv.ts`).
- **Breakout rooms.** Each breakout is a Room of its own under the same meeting (its own media:
  PC to PC, or the relay if a breakout of a relay meeting has more than 8), so the Room engine is
  reused as it is: the hub moves a device from one Room to another and the engine reconnects
  without leaving the meeting. The host sets them up in a sheet of columns (drag, pick, or deal at
  random), with an optional timer; sends a note to every room; visits or moves anyone; and calls
  everyone back, which shows a 60-second countdown to everyone first (the timer running out does
  the same). The conversation's chat and the meeting chat are shared by all rooms
  (`apps/hub/src/breakouts.ts`).
- **Noise suppression.** RNNoise (Xiph, BSD-3-Clause) compiled to WebAssembly, run as an
  AudioWorklet (`@sapphi-red/web-noise-suppressor`, MIT), bundled beside the app like the
  segmenter. It cleans the microphone before it is sent, recorded or used for "who is speaking";
  on by default, switched in the Room's sound menu (the small NS tab on the mic). Phones keep the
  browser's own filters for now.
- **Control room and audit.** Meeting settings: who waits in the lobby by default, join before the
  host, guest links allowed, the largest recording kept, with consent before video and recording
  as before. Meetings starting and ending, admissions and denials, lock, removals, guest links
  turned on, off or renewed, guests knocking, joining and removed, breakouts, and recordings
  stored, shared, downloaded, deleted and purged go into the audit log.

Measured on the e2e harness (one shared Linux machine, software rendering, fake cameras): a
browser guest's first frame of the host's camera about 0.8 s after the host clicks Admit, and the
host's first frame of the guest's about 0.9 s; with strong noise suppression on and off,
in a four-person gallery, the renderer used 16.7% and 18.9% of one core with it on against 19.6%
and 14.7% with it off (two runs, medians of three 4-second samples): the difference is smaller than
the machine's own noise, because the worklet works on the audio thread in 10 ms frames. Long tasks
on the main thread over 12 seconds were 12 and 6 with it on and 20 with it off (the gallery's
software video rendering causes them), so it does not stall the interface. Hub tests: `meet-guests.test.ts` and `meet-m2.test.ts`; Worker tests:
`apps/gateway/test/gateway.test.ts`; end-to-end runs: a guest in headless Chromium through the
gateway with an Electron host, and four apps in breakout rooms.

*Dexterity Meet, delivered (15 November 2026):* the public face of meetings
([DEXTERITY-MEET.md](DEXTERITY-MEET.md)). Every meeting has a clean address on a free Cloudflare
Pages project, `dexterity-meet`, whose only code passes requests to the gateway through a service
binding (`apps/meet-site`), so guests never see the Worker's address; the address is configuration
(Control room → Outside the office → Meeting site), ready for the office's own domain. Hosts name
a meeting's page (checked, unique, homograph-safe, released with a 30-day grace period); personal
rooms are named from the person. The landing page (`apps/gateway/meet/landing.ts`) is one drawing
sheet: before the passcode only the date, time and "Meeting with Dexterity Design Services" (title
and first name when the host allows it); after it, the whole title block, a countdown or "in
progress since", Add to calendar (.ics, Google, Outlook.com), the device check, name and Join, and
"Open in Dexterity Connect" for staff; waiting, lobby, reconnecting and closing states (time spent,
the host's note, the next time). Unknown, ended, cancelled and switched-off meetings get one
answer before the passcode; wrong passcodes share the guest socket's lockout; the gateway passes
only an allowlist of fields; strict CSP and headers, no third-party requests (fonts served by the
site). The Calendar dialog, the Meet lens and the Calendar's meeting details show the clean link;
reminders open the Room directly. Tests: `packages/core/test/meetlink.test.ts`,
`apps/hub/test/meet-public.test.ts`, `apps/gateway/test/gateway.test.ts`, and the end-to-end
`apps/desktop/e2e/meetlink.mts` through `wrangler pages dev` bound to `wrangler dev`.

*Annotation, delivered (November 2026):* live pointers (`apps/desktop/src/renderer/pointers/`,
`packages/core/src/pointers.ts`). In a Room the messages travel over each link's data channel (or
the hub's `room.data` on the relay), at most 30 a second, positions relative to the shared picture;
for a picture or a whiteboard several people look at together, the hub keeps who is looking and who
presents (`apps/hub/src/pointers.ts`, `point.*`). Ink strokes are capped at 400 points. The
presenter's own screen shows the pointers in a transparent, click-through, always-on-top window
(on Linux only where the desktop composites windows). Tested in `packages/core/test/pointers.test.ts`,
`apps/hub/test/lounges.test.ts` and end to end with two app instances.

*Markers that land where they are placed (November 2026).* A numbered marker is a disc centred on
the exact point, with datum ticks around it, and its note beside it (on the left near the right
edge); while the note is written a dashed marker shows where it will land. (It used to be a
balloon 20 px up and to the right of a 3 px dot, which read as the marker landing beside the
click.) Positions are fractions of the shared picture, found inside the video's letterbox
(`pictureBox`, the same mapping remote control uses), so a window of any size or shape, a scaled
down video and a phone all agree. The presenter's pointer window places marks from the shared
display's and the window's real bounds (`overlayBox`; the main process sends both as the window
moves, `main/assist/overlay.ts`), because Windows may create a window on a second monitor at the
main monitor's scaling or move it; it follows its display when monitors are plugged in, moved or
rescaled, and so does remote control's injection rectangle. The presenter's own Clear all and
Pointers off now reach their pointer window too. Round-trip tests in `pointers.test.ts` check the
viewer's marker, the presenter's screen and the injected pixel agree within 1 px for 100 to 200 %
scaling, monitors left of or above the main one, portrait screens and odd window sizes; the
e2e `meetui.mts` places markers on a shared screen and reads their positions on the viewer's
video and in the presenter's pointer window (also with that window moved off the display).

**M3: webinars.** Registration, roles, Q&A, handouts, practice sessions, live streaming, follow-up
and remote control.

*Delivered (November 2026)*; remote control came after Help Me (see *Give control* below):

- **A webinar is a meeting of kind `webinar`** (`apps/hub/src/webinars.ts`, types in
  `packages/core/src/webinar.ts`). The organiser plans it on the Meet lens (title, description,
  date, length, up to 7 panelists, approval, whether the office sees it listed, the registration
  questions). Its organiser (the meeting's host, with co-hosts) and panelists meet in a PC-to-PC
  Room, the *stage*, with a private backstage Space for their chat and files. Attendees never enter
  that Room: the hub refuses them (`rooms.ts`), so they are never seen or heard, and they see a
  clean stage, not a gallery of each other. The Room sheet adds the stage bar (practice or LIVE,
  who is watching, Go live, End, the stream's health, a preview of what attendees see) and the
  panel's webinar tabs: Questions, Audience, Polls and Handouts (`meet/webinar/StageTabs.tsx`).
- **One stage, composed once.** The hub chooses a *broadcaster*: an organiser's PC on the office
  network (else a panelist's there, else any PC on the stage; it changes over when that PC
  leaves). It composes the stage on a canvas, 1280×720 at 25 frames a second driven by a worker's
  clock (so it keeps moving behind other windows): everyone on the stage as tiles with zone
  captions, a shared screen large, a question the organiser shows on the stage as a ruled
  callout, and a title strip with LIVE in amber; the voices are mixed (`meet/webinar/compositor.ts`).
  That one picture and sound go out three ways (`meet/webinar/broadcast.ts`).
- **Attendees on the office network: the relay.** The broadcaster sends the stage once to a relay
  room of its own on the hub's mediasoup (`stage:<room>`); each attendee takes two tracks from it,
  so a large audience costs the office little (up to 500 watching). Only the broadcaster may send
  to that room; the hub checks it on every `relay.produce`.
- **Remote attendees: the decision.** Browsers through the gateway, and the app outside the office,
  cannot reach the relay (the office opens no ports, and a TURN server on the internet cannot reach
  a private address: the M2 reasoning). Compositing on the hub would need the hub to receive every
  panelist's media, which only the relay could do, and HLS through the gateway would carry video
  through Cloudflare's Durable Object. So **the broadcaster's PC sends the composed stage straight
  to each remote viewer**, one WebRTC connection each, through TURN when needed, **at most 25**
  (about 25 × 1.5 Mbit/s of upload on that PC). The hub counts the seats: earlier viewers keep
  theirs, a seat that comes free goes to the next viewer waiting, and anyone beyond the 25 is told
  plainly that the webinar sends to as many viewers outside the office as it can, keeps the
  questions, votes and poll, and sees a link to the live stream's page when the organiser gave one.
  Measured on the e2e harness: see below.
- **Registration** (`/w/<ID>` on the gateway, `apps/gateway/webinar/`): the webinar's details,
  name, email and the organiser's questions (a line of text or one of a list, each required or
  not). Auto-approve gives the personal link at once; manual approval gives it too, and it opens
  the webinar once the organiser approves (the page checks again every 20 seconds). The link is
  `https://<gateway>/w/<ID>/watch#<token>` (128 random bits, in the fragment); it identifies the
  person in the report. The gateway drops forms with the honeypot filled, takes JSON of at most
  16 KiB, allows 5 registrations an hour per address and 300 an hour in all (in the Durable
  Object's storage); the hub checks it all again, refuses duplicates without revealing the link,
  and keeps the organiser's cap (up to 5,000). The registrants table approves and turns away (one
  or many), exports CSV and writes invitations and reminders.
- **Email: the decision.** The hub has no mail server and no SMTP setting (nothing in the code
  sends mail), and faking it would be worse than not sending. So the app **writes** the mail: per
  registrant or for all, the invitation or reminder text with their personal link, an `.ics` with
  the same link (`packages/core/src/ics.ts`, one VEVENT per person), and a mail-merge CSV; the
  organiser sends them from their own mailbox. It says so where the texts are made.
- **Q&A, polls, hands, reactions, handouts.** Attendees ask (anonymously when the organiser
  allows; then nobody sees the name, the organiser included) and vote; the list is sorted by
  pinned, then votes, then time. Panelists mark a question answered live or answer it in writing;
  the organiser dismisses, pins, or shows it on the stage. Updates reach everyone at most once a
  second, coalesced, so a large audience does not flood the hub. Polls are the webinar's own (the
  M1 polls live in a conversation attendees are not in), launched live, with results shown to
  attendees or kept for the stage; each answer is in the report. Hands queue for the organiser in
  the Audience tab; reactions float up every viewer's stage. Handouts are files the organiser
  attaches (up to 12, 50 MB each): the app downloads them through the hub's file route (allowed
  for an hour after asking), browsers receive them in pieces over their connection; every download
  is in the report.
- **Practice and go-live.** Opening the stage starts the practice session; attendees who come early
  wait on a "starting soon" sheet with a countdown in ruled cells (and can already ask questions).
  The organiser clicks Go live; ending the webinar tells every viewer and closes the stage. A stage
  closed during practice goes back to waiting.
- **Invited to speak.** The organiser invites someone from the Audience tab; they see an invitation
  and choose. In the app they come onto the stage with their mic, or their camera too; from a
  browser the watch page opens the meeting page with a one-time pass (two minutes, used once,
  no lobby, their registered name). Back to the audience returns them to watching (the browser
  page goes back to the watch page, which kept their link).
- **Live streaming.** The organiser enters the service's RTMP address and key (the key stays on
  the hub; the app shows its last four characters) and an optional watch page. While streaming,
  the broadcaster records the stage (WebM, VP8 and Opus) in one-second pieces and sends them to
  the hub over its connection; the hub pipes them into ffmpeg, which encodes H.264 and AAC and
  sends FLV to the service (`apps/hub/src/webinar-stream.ts`). The hub finds ffmpeg at the path an
  administrator set in the webinar's Live stream tab, or `DEX_FFMPEG`, else on PATH, else in
  `C:\Program Files\ffmpeg\bin`, `C:\ffmpeg\bin` and the winget, Chocolatey and Scoop folders, and
  needs an H.264 encoder (libx264, OpenH264 or Media Foundation). **On Windows**: on the hub PC,
  `winget install --id Gyan.FFmpeg -e --scope machine` in an administrator PowerShell (or unzip a
  release "essentials" build so that `C:\ffmpeg\bin\ffmpeg.exe` exists), then restart the hub or
  set the path. Health comes from ffmpeg's progress: bitrate, frames per second, dropped frames,
  time sent and the state (starting, live, stalled, failed with ffmpeg's last line, with the key
  removed). If ffmpeg stops while streaming, the hub tries again up to five times, asking the
  broadcaster for a fresh recording; a new broadcaster starts a fresh one too.
- **Follow-up.** After the webinar the organiser writes a thank-you, picks a recording (its office
  link is turned on) and a link for people outside, and an optional survey (a form of questions).
  Colleagues who watched get it in the app from the system bot, with a `dexconnect://webinar/ID/survey`
  link that opens the survey; registrants get email text (a thank-you if they attended, "we missed
  you" if not), with their own survey link on the gateway (`/w/<ID>/survey#<token>`).
- **Reports.** The webinar's report (`web.report`, and the meeting report's webinar part in
  `meet-reports.ts`): registrants with attended or no-show and minutes watched while it was live,
  attendees (office or registered), questions with votes and answers, each poll with each person's
  answer, handout downloads, the survey's answers; all of it in the CSV.
- **Remote control** was not in M3 itself: it came once Help Me had built the input helper (below).

Hub tests: `webinars.test.ts` (planning, registration and approval, invitations and `.ics`, practice
and go-live, attendees who cannot publish, the routes, Q&A, polls, hands, handouts, speakers from
the app and the browser, follow-up, survey, report and CSV) and `webinar-stream.test.ts` (finding
ffmpeg, progress as health, a real stream to a local RTMP listener, a failing one without the key);
Worker tests: the webinar pages, requests answered by the hub, the honeypot, form limits and
registrations per address (`apps/gateway/test/gateway.test.ts`).

Measured on the e2e harness (the real gateway Worker under `wrangler dev`, three Electron apps and
headless Chromium on one shared Linux machine, software rendering, fake cameras): from the
organiser clicking Go live to the first frame of the composed stage, about 1.1 s for an attendee
in the app through the relay and about 1.2 s for a browser attendee straight from the organiser's
PC; the stage arrives at 1280×720. The live stream to a local RTMP listener (ffmpeg in listen
mode) ran at 1.1 to 1.7 Mbit/s (two runs) with H.264 and AAC, and the listener received over 400 frames in
the run. The run covers registration and approval, the countdown sheet, practice and go-live, an
attendee refused when publishing, Q&A, a poll, a raised hand, a speaker invited and brought back,
handouts in the app and the browser, folding the sheet away, the live stream, the end, the
follow-up, the survey in the app and in the browser, and the report.

### Give control (remote control in meetings), delivered (November 2026)

While someone shares a whole screen in a meeting or on a webinar's stage, **the presenter** (the
person sharing) can let one other person use their mouse and keyboard. It is the support session's
remote control (docs/HELP-DESK.md) with the meeting's people: the same consent sheet, input path,
rate limit, blocked chords, stop keys and injection on the presenter's PC, refactored into shared
pieces rather than copied.

- **Entry points.** *Give control…* in a person's menu (their tile's or the People tab's), shown
  only to the person sharing. *Ask for control* on the shared screen for the people watching it:
  the presenter gets a request sheet (*"Ravi Kumar asks for control"*: **Refuse** or **Accept…**);
  a refusal is told to the asker; asks are limited to four a minute per person.
- **Consent.** Either way the presenter then sees the same separate sheet as a support session:
  *"Let Ravi Kumar use your mouse and keyboard?"*, what that means, how to stop it, that system keys
  are never passed on, and when it ends; nothing happens until **Allow control**. Only a whole
  screen can be given (not one window).
- **While control is on.** The presenter has the amber banner across the app with a big **Stop
  control**, the share bar above everything (amber, with **Stop control** and **Stop sharing**)
  and an amber frame around the shared screen, and **Shift+Esc** or **Ctrl+Alt+Shift+S** stops it from anywhere,
  even while the other person types. The controller sees an amber edge round the picture and
  *"You are controlling Priya Raman's screen"* with **Release**; everyone else sees who is
  controlling. One person at a time: giving it to someone else means taking it back first.
- **Input.** The controller's pointer, buttons, wheel and keys become the same small events as in a
  support session (positions relative to the shared picture, `KeyboardEvent.code` keys), batched
  and sent to the presenter only: over that link's data channel PC to PC, or through the hub
  (`room.data`) on the relay. The presenter's main process takes input only from the device it
  was told and drops anything else, maps positions onto the shared display, and applies the 120
  events a second and the blocked chords.
- **It ends on its own** when the presenter stops sharing (or switches to one window), when either
  person leaves the Room (or is moved to a breakout), or when the meeting ends; the presenter's PC
  stops first and releases anything held down, and both are told why.
- **Not offered** to phones (no input to give) or attendees invited onto a webinar's stage (only
  its organiser, co-hosts and panelists can be given control); a Mac presenter's screen is view
  only (the person menu says so, and viewers see *VIEW ONLY · MAC*), as is a Linux desktop without
  X11 and xdotool.
- **Guests in a browser** (through the gateway) can be given control of a screen shared from the
  office app, but only when the presenter picks that guest on purpose: *Give control to this
  guest…* (marked GUEST) in the guest's person menu, or **Accept…** on the guest's own ask, whose
  sheet says *"A guest from outside the office, joining from a browser. Accept only if you know
  who this is."*; the consent sheet says so too, the banner marks the controller GUEST, and the
  app sends `guest: true` with the grant (the hub refuses a guest without it). On the meeting page
  the guest sees **Ask for control** over a screen that can be controlled (with a mouse and
  keyboard only, not on a phone), who controls it now, and, while they have it, an amber surface
  over the picture (*"You are controlling Priya Raman's screen"*, **Release**). Their pointer,
  buttons, wheel and keys travel as `{ t: 'input', e }` frames through the gateway (at most 15 a
  second, well inside its guest limit); the hub decodes and cleans them (`decodeInputBatch`) and
  then they take the same path as an app's input, so the presenter's PC checks them again. The
  guest hears a refusal and why control ended. The grant and its end are audited with `guest:
  true` and the guest's name.
- **A screen shared from a browser is view only**, said plainly: a web page cannot let anyone use
  the computer it runs on. The guest's own shared screen carries *VIEW ONLY: a screen shared from
  a browser is view only…*, people in the app see *VIEW ONLY · BROWSER* on it, and nobody is
  offered Give control or Ask for control for it (from a browser to a browser or to the app).
- **Administrator windows and UAC prompts** stay out of reach: the input helper runs with the
  presenter's own rights, so Windows keeps its input off elevated windows and the secure desktop
  (docs/HELP-DESK.md); the presenter answers those prompts.
- **Shift+Esc** takes control back at once, from anywhere, as well as Ctrl+Alt+Shift+S (support
  sessions too). Both are blocked chords, so the person in control can never send them.
- **The hub** keeps one grant per Room (`apps/hub/src/meet-control.ts`, `room.control.*`): only the
  sharing device grants, only to someone allowed; on the relay it passes input events only from
  the person granted and only to the presenter (anyone else's are dropped); it ends the grant when
  the Room changes; and it audits `meeting.control.granted` and `meeting.control.revoked` (the
  presenter, the controller, from, to, how long, and why it ended). Rules shared with the apps
  are in `packages/core/src/meet-control.ts`; the app's side is `apps/desktop/src/renderer/meet/`
  (`Control.tsx`, `control-store.ts`).

Tested in `apps/hub/test/meet-control.test.ts` (granting, who may send, asking and refusing, ending
on its own, who is not offered it, the webinar stage, the audit), `apps/hub/test/meet-control-guest.test.ts`
(a guest asks, is refused, is granted only when picked, their cleaned input reaches only the presenter,
release, leaving, the browser's view-only screen, the audit) and `apps/desktop/test/assist.test.ts`
(input only from the allowed device), and end to end on Linux under Xvfb with xdotool: two apps in
a meeting, one shares and gives control from the other's person menu, and the other's pointer
moves the real X pointer and clicks a button in the presenter's window; Stop on the banner ends it
and input afterwards (from the controller's view, through the hub, or straight to the main
process) is ignored; asking, accepting and the stop keys; and stopping the share ends it. The
e2e `meetui.mts` adds a guest in headless Chromium through the real gateway Worker: the guest
asks, the presenter accepts (GUEST on the request and the consent), the guest's click presses a
button in the presenter's window through xdotool, Shift+Esc ends it and later input goes nowhere;
then app to app; and a screen the guest shares from the browser is view only on both sides. The
Windows input helper itself is not run on Linux (its own CI job compiles and drives it); there the
same events go to xdotool.

### The meeting page's toolbar and chat boxes (November 2026)

- **Raise hand** on the browser meeting page kept the tile tag's 20 px style when pressed (the
  tag and the pressed tool shared the class `hand`): the tag is now `.tags .hand` and the pressed
  tool `.tool.raised`. Every tool keeps one width whatever its state (Mic on / Mic off, Raise hand
  / Hand up), and on a phone each shows one short word (Mic, Cam, Share, Hand, React, Chat) with
  the whole label as its accessible name; the webinar page had the same clash and is fixed alike.
- **Meeting chat boxes grow** with the text (the browser page and the app's *Everyone here* and
  meeting conversation tabs): one line, then up to six ruled lines with square corners and an
  accent edge, then they scroll. Enter sends, Shift+Enter starts a new line, and Enter while an
  input method is composing a word (Hindi, Tamil) is left to it (`packages/core/src/compose.ts`:
  `growHeight`, `enterAction`, `autoGrow`; the app's hook is `renderer/autogrow.ts`
  `useAutoGrow`, ready for any other composer). The meeting page keeps one writing box per
  meeting, so a half-written line and its focus survive lines arriving (it was rebuilt each time).
  Tested in `packages/core/test/compose.test.ts` and `meetui.mts`.

Each phase ships with end-to-end tests that drive several app instances through the feature. The
performance targets above are measured in CI-like runs on the e2e harness.

### Who is waiting: knocks, delivered (November 2026)

**The problem it fixes.** A guest who opened a host's link while the host was not in the Room (a
standing personal room shared with a client, a scheduled meeting not started yet) waited for the
Room to open, and nobody was told: the lobby list lived only inside a running Room. Now everyone
waiting for a meeting is news to everyone who may let them in, wherever they are in the app, in
every kind of meeting: personal rooms, Calendar meetings, instant meetings (*Start meeting* in the
Meet lens), and Rooms of conversations with a lobby.

**Who is told.** The meeting's host and its co-hosts, and the hosts and co-hosts of its running
Room (someone made co-host in the Room is told about everyone still waiting). Office members only;
never bots or guests.

**What they get, for each person waiting (a knock):**

- **A notification** through the app's own path (`alertUser('personal', …)`): a system notification
  when the app is minimised or in the background, by the person's notification settings and quiet
  hours ("None" and quiet hours silence it; "Mentions and Direct messages" still lets it through,
  as a knock is addressed to you). Title *Waiting in the lobby · Your personal room* (or the
  meeting's title), body *Dana Wright (guest, name not verified) asks to join*. Clicking it opens
  the indicator's list. Not sent while you are looking at that meeting's own Room (its lobby strip
  shows the knock there). Phones get it the same way (they share the renderer); a phone that is not
  connected gets Nib's message through the usual missed-message push.
- **The indicator** in the title bar, reachable from every lens and sheet: amber **N WAITING** while
  anyone waits. Its list groups people by meeting: name (a browser guest's marked *GUEST · NAME NOT
  VERIFIED*: they typed it themselves), how long they have waited, **Decline** and **Admit**, and
  **Admit all** when several wait for one meeting; and a note when no host is in the Room or it is
  not open (*Admit opens it for them; they wait there for you*). It also lists **your meetings
  running without you** (people inside, guests included) with **Join**, as a quieter teal *IN YOUR
  ROOM* mark when nobody waits.
- **A corner card** that drops in when someone knocks (top right; a phone shows the newest only)
  with Decline, Admit, and a close button that keeps it in the indicator.
- **Nib's card** in their conversation with Nib (`nib.card` kind `knock`, posted whether or not day
  sheets are on): the meeting, its ID, the name (a guest's marked as unverified), *WAITING SINCE
  14:06 · 3 MIN*, and **Admit** and **Decline** that work from the card itself, on a PC or a phone.
  The card changes in place when anyone answers (*You let them in at 14:08* / *Priya Raman turned
  them away at 14:08*), when the person comes in (*In the meeting since 14:08*), gives up (*Left the
  lobby at 14:07, before anyone answered*) or the meeting ends first: no stale buttons. Answering
  an answered knock says who already did. At most 20 knock cards per meeting in ten minutes (a link
  shared too widely); the notification and the indicator still come. Nib's message itself does not
  notify a second time.

**Admit when the Room is not open (decided behaviour).** Admit lets the person in at once: they
open the Room themselves (no one is rung, as the meeting has not started for its invitees) and
wait there; the host's card and indicator then offer **Join now**. The guest's page says *Priya
Raman let you in and has been told you are here. They join you shortly.* until a host comes in.
Sound: the guest is alone in the Room, so nothing they say reaches anyone until a host joins; the
host's app never joins by itself (Admit never turns on anyone's microphone). A colleague waiting
for a personal room (they wait for its host) is let in the same way. A let-in person who does not
come within 15 minutes waits again.

**The guest's page is honest.** In the lobby it says *The host will let you in* when a host is in
the meeting, and otherwise *The host has been told*: *Priya Raman is not in the meeting yet. They
have been told you are waiting, and will let you in when they open it.* It changes by itself when a
host comes in or leaves, and is announced to screen readers when it changes.

**Joined notices.** When someone comes into a meeting you organise (personal room, Calendar or
instant meeting) while you are not in it, you are told: a notification only when the app is in the
background (*Joined your meeting · Weekly piping*, *Ravi Kumar is in the meeting without you*,
opening the meeting), the indicator's *Running without you* row with **Join**, and a let-in guest's
knock card shows they came in.

**Inside the Room.** A host sees the lobby strip across the top of the Room whatever panel tab is
open: *LOBBY · 2*, each name (guests marked as not verified) with **Decline** and **Admit**, and
**Admit all**; it is announced to screen readers as people arrive. The People tab keeps its full
list.

**The meeting chat** (the chat everyone in the Room reads, guests too): a line from someone else
while the app is minimised or in the background is a system notification (*Meeting chat · Client
review*, *Dana Wright (guest): Shall we start with sheet 3?*), by the notification settings and
quiet hours, never for your own lines; clicking it brings back the Room on its Chat tab. In the
app, with the Chat tab closed, the tab carries a teal unread count (the chat it shows: the meeting
chat when the Room has guests or people from outside, otherwise its conversation's unread
messages, never both for the same line), the folded Room's chip carries it too, and a short
preview of the line rises at the foot of the Room for five seconds (no sound, no focus taken,
still when motion is reduced); clicking it opens the chat.

**End for everyone, always reachable.** For whoever may end the meeting (its host and co-hosts),
**End for everyone** sits beside **Leave Room** in the Room's title block on every panel tab (it
moved there from the People tab), and the folded Room's chip in the title bar carries **END**, so
it can be ended from any lens. Both ask first (*End the meeting for everyone?*, **End for
everyone** / **Keep it going**). Hidden from people who cannot end it.

**Where it lives.**

- **Hub**: `apps/hub/src/meet-lobby.ts` (`MeetLobby`): one knock per waiting device, made and closed
  by watching the Rooms (`rooms.ts` reports every lobby change through `RoomHost.lobby`:
  `changed`, `decided`, `entered`), whether the person waits in a running Room's lobby or for the
  Room to open (the pre-start list was invisible before). `Rooms.answer` lets people in or turns
  them away from outside the Room; a person let in before the Room is open is pre-admitted and
  opens it (no ringing). Ops `meet.knocks` (the board: open knocks for you, your meetings running
  without you) and `meet.knock.answer` (`id`, or `meetingId` with `all`); events `meet.knocked`,
  `meet.knocks` (sent only when a person's board changed) and `meet.joined`. Nib posts the card
  (`Nib.postKnock`) and draws it from `nib.card`, only for people who were told. Guests:
  `meet-guests.ts` sends `lobby` frames with `hostIn` and a Room view with `hostAway`.
- **Types**: `packages/core/src/meet-lobby.ts` (`KnockView`, `LobbyBoard`, `HostedLive`,
  `JoinedNotice`).
- **App**: `apps/desktop/src/renderer/meet/knocks.ts` (the store and notifications),
  `LobbyBell.tsx` (the indicator, its list, the corner cards and the Room's lobby strip),
  `KnockCard.tsx` (Nib's card), `ChatPeek.tsx` and `live.ts` (the meeting chat's count, preview and
  notification), `EndAll.tsx` (End for everyone); deep links `dexconnect://lobby/…` and
  `dexconnect://meetchat`.
- **Guest page**: `apps/gateway/meet/landing.ts` and `room.ts`.

**Tests.** `apps/hub/test/meet-lobby.test.ts`: a browser guest at a personal room while its host is
elsewhere (event, board, Nib card naming the guest as unverified, Admit from the card opening the
Room for the guest without ringing, the joined notice, the host joining and the guest's page
following, answering twice); Decline from the card, and who may not see or answer it; a colleague
waiting for a personal room let in and opening it; an instant meeting with a co-host told too, a
knock answered from the Room's own list reaching the card, a guest who gives up, Admit all by
meeting; the organiser told when someone joins without them, and not once they are in. End to end:
`apps/desktop/e2e/lobby.mts` with the real gateway Worker (`wrangler dev`) and a browser guest
(the notification calls are recorded in the main process; the background is a minimised, unfocused
window).

### Hold, call waiting and Show screen, delivered (November 2026)

**Hold.** Anyone in a call or meeting can put it on hold (**Hold** in the Room's title block). Their
seat is kept on the hub (`RoomParticipant.held`), their microphone, camera and any shared screen stop,
and they hear nothing; nobody connects to a seat on hold (the hub drops signals to and from it) and
it reaches out to everyone again when it comes back. The others see the tile hatched with an ON HOLD
stamp and a toast; when everyone else has put the call on hold, a line says so and a quiet tone
plays now and then so silence does not read as a dropped call. Browser guests see an ON HOLD
banner with the names (the guest view leaves held seats out of `seats`, so the page never dials
them). The call on hold waits in a small title block in the corner with how long it has waited,
**Resume** (or **Swap to it** while another call is live) and **End**.

**Call waiting.** A call that comes in while you are in one plays a short waiting tone instead of
the ring and offers **Hold and answer** (the live call keeps your seat, on hold) or **End and
answer**; Join on a conversation's Room button does the same. A device is live in one Room at a
time: resuming a held call holds the live one in its place.

**Edge cases.** One call on hold at a time (with one already held, answering ends the live call); a
lounge or a webinar stage is left, never held; a one-to-one ends when the other person hangs up,
held or not, and the device is told ("The call you had on hold has ended"); a host taking someone
out, or ending the meeting, reaches the held call too; breakouts leave a held seat where it is; a
device that disconnects loses its held seats with the rest; hold is refused to anyone not in the
Room (`room.hold`).

**Show screen.** A conversation's header has **Show screen** beside the Room button (also *Screen
only* in its menu): pick a screen or window and a Room opens with `share` set, asking for no
microphone or camera, straight into the presentation. Its members get a calm teal card (*is showing
you their screen*, one soft tick, no ringing) with **Watch**; watchers join with nothing captured
(their microphone shows off; **Mic on** asks for it then), and the pointers, markers and Give control
work as in any Room. Nobody watching does not close it: it stays until the presenter stops.

**Code.** `apps/hub/src/rooms.ts` (`room.hold`, `share`, `leaveAll(…, keepHeld)`), `breakouts.ts`,
`meet-guests.ts`; `apps/desktop/src/renderer/rooms/engine.ts` (`hold`, `resume`, `leaveHeld`,
`answer(video, 'hold' | 'end')`, `startShare`, `screenStreamOf`), `RoomUi.tsx` (`IncomingCall`,
`HeldCallBar`), `Stage.tsx`; `chat/Pane.tsx` (`RoomButton`); `apps/gateway/meet/room.ts`.
**Tests.** `apps/hub/test/hold.test.ts`; end to end `apps/desktop/e2e/nine.mts` (two apps: hold,
the other side's ON HOLD, call waiting with Hold and answer, swap, end; Show screen watched with no
microphone).

### Joining from a browser with no app, and a guest's position (December 2026)

**The https link beside the app link.** Every meeting has two links: `dexconnect://meet/<ID>`,
which opens the app, and its page on the office's meeting site,
`https://dexterity-meet.pages.dev/<ID or name>`. Pasted into a browser, the first only asks to open
an app; the second is a page. The app shows both wherever it offers a meeting's link: the Meet lens
(your personal room, On now, Upcoming), the Calendar's meeting dialog (**Copy app link** and the
page), and now the Room's title block, where **ID 482-913-207** copies the app link and **Browser
link** beside it copies the https one.

- For the host or a co-host, **Browser link** copies the page with the passcode
  (`…/482-913-207#Hx7kP2qR`). If the meeting's browser link was off, it is turned on first, and
  the notice says so. When the office has turned guest links off, or the gateway is not set up,
  nothing is copied and the notice says why.
- For anyone else in the meeting it copies the page without the passcode: only hosts see a
  meeting's passcode. The page then asks for it.

**The page: two ways in.** Every meeting's page (with the passcode, before it, and for an ID that
shows nothing) offers **Open in the app** (the `dexconnect://` link) and **Join in this browser**,
which leads to the name (or to the passcode first).

**How a colleague is identified in the browser: a named guest, through the lobby.** A person at
Dexterity with no app on the computer in front of them joins exactly as a guest from outside does:
they type their name, wait in the lobby, and a host lets them in. They are shown as a guest, they
get the meeting and nothing else (no Directory, no conversations), and their name is marked as not
verified where the host decides. The other choice, signing in to their account in the browser, was
not taken:

- A browser can only sign in to the office with a code made on a device that is already signed in
  (docs/REMOTE-ACCESS.md). Someone with no app has no such device, so it would not work for the
  person this is for; and a password typed into a page on the internet is what pairing avoids.
- The guest path exists, is rate-limited and audited, and the host stays in charge: the lobby is
  the check, by a person who knows who they expect.
- Someone who has paired the web app (apps/web, the iPhone app) is signed in there already and
  joins from it as themselves.

**A call started in a Direct chat.** Its Room is held under a meeting like any other (kind
`conversation`, the person who started it is the host), so it has an ID, an app link and a page.
**Browser link** in its title block turns the browser link on and copies it. Whoever joins that
way is in the call only: a browser guest never becomes a member of the Direct conversation, whose
messages stay end-to-end encrypted between the two people. Before the passcode the page shows no
title and no host for such a call.

**Position.** Beside **Your name**, the page has an optional **Position** field (for example
*Piping Lead*). It is the guest's own claim, like the name: nobody verifies it.

- *Checked twice.* The page checks it, and the hub checks it again (`positionProblem` in
  `packages/core/src/meet-position.ts`): up to 60 characters; letters, digits and spaces of any
  language and `. , & / ' + # -`; no brackets, quotes, colons, line breaks or markup. A position
  that fails is refused with a message and the guest is not put in the lobby. It is always put on
  screens as text.
- *Kept with the attendance.* It travels in the join frame through the gateway (which passes
  guest frames as they are) to the guest's session on the hub, and is stored with the guest's
  attendance (`meeting_attendance.position`), so it outlasts the meeting. The audit trail's
  `meeting.guestKnocked` and `meeting.guestJoined` entries carry it.
- *Shown.* In the Room's lobby list and the knock (*Asha Rao (Piping Lead, guest, name not
  verified)*), beside the name in the People list, in the meeting's report, and in the recap's
  attendance. Other guests see it on the guest's tile flag.
- *In minutes, decisions and Office memory.* The office model's list of people names a guest as
  *Asha Rao (Piping Lead, guest)*; a decision's proposer and approver are written that way in the
  minutes, in the decision drafts and the register (so in Office memory, which reads the register).
  Transcript lines keep the plain name, so lines still match their speakers.

**Company.** Beside Position the page has an optional **Company** field (for example *Acme
Engineering*), also the guest's own claim.

- *Checked like the position* (`companyProblem`, same file): up to 60 characters, the same
  characters; a company that fails is refused and the guest is not put in the lobby.
- *One line with the position.* It travels in the join frame as `company`. The hub joins the two
  with a comma (`guestLine`: *Piping Lead, Acme Engineering*; either alone if only one was typed)
  and keeps that one line as the guest's position. So everything above that shows or stores a
  position shows this line (*Asha Rao (Piping Lead, Acme Engineering, guest)*), and there is no
  separate company column: `meeting_attendance.position` holds up to 122 characters
  (`GUEST_LINE_MAX`). The two cannot be told apart again once the hub has them.
- A webinar speaker's page has neither field.
- Checked by `packages/core/test/meet-position.test.ts`, `apps/hub/test/meet-position.test.ts`
  and the e2e `guesttile.mts` (the host's lobby row, and the form at phone width).

**Deploying.** The page's changes are part of the gateway and meeting site, which the agent cannot
deploy: an owner clicks **Update the gateway** in Control room ▸ Outside the office. Until then the
old page is served (no Position field, the small *Open in Dexterity Connect* line); the hub and
app changes work with either page.

**Code.** `packages/core/src/meet-position.ts`, `meet.ts` (`GuestUp` join, `RoomVisitor`,
`GuestSeat`, `MeetingReportPerson`), `meet-lobby.ts` (`KnockView`, `knockWho`), `meet-threads.ts`
(`RecapPerson`); `apps/hub/src/meet-guests.ts`, `meet-reports.ts`, `meet-threads.ts`,
`meet-lobby.ts`, `meet-ai.ts`, `hub.ts` (`occPeople`, the register's `findPerson`);
`apps/gateway/meet/landing.ts` (`waysIn`, `joinPanel`), `room.ts`;
`apps/desktop/src/renderer/meet/GuestLink.tsx` (`BrowserLinkButton`), `rooms/Stage.tsx`,
`meet/Recap.tsx`, `Report.tsx`, `knocks.ts`.
**Tests.** `packages/core/test/meet-position.test.ts`; `apps/hub/test/meet-position.test.ts` (a
Direct chat's call joined from a browser, the hub's validation, the report, the recap and a
decision's proposer); end to end `apps/desktop/e2e/m2-guest.mts` (Browser link, the two ways in,
the position in the lobby, the People list and the report).

## Meeting threads, action points and recaps

*Delivered (November 2026): designed first, described here as built.* After any meeting, everyone
who was invited or attended finds everything from it in one place, and during the meeting an action point takes one line or one key. Code: the
hub's `apps/hub/src/meet-threads.ts`, the shared rules in `packages/core/src/meet-threads.ts`, the
app's `apps/desktop/src/renderer/meet/` (`actions.tsx`, `Register.tsx`, `Capture.tsx`, `Recap.tsx`,
`threadcards.tsx`) and the guest page `apps/gateway/meet/room.ts`.

### 1. Every meeting has a thread

A meeting's **thread** is a conversation, so everything a conversation already does (search,
files, pins, notes, boards, polls, Decisions, retention, legal holds, export, offline catch-up)
works on it unchanged. Nothing new stores messages.

| Meeting | Its thread |
| --- | --- |
| Instant meeting | Its private Space (as today) |
| Personal room | Its Space, made the first time it is used (as today) |
| A conversation's Room | That conversation |
| Calendar meeting set in a conversation | That conversation |
| Calendar meeting with "Conversation: None" | **New:** a private Space made when the meeting is saved (when it has someone besides the organiser, or is held as a call), named after it, with the invitees in it. Old events get one the first time it is needed. It replaces the group Direct the Room used to open, so guests' chat can live in it (below). |
| Webinar | Its backstage Space (organisers and panelists) |

- **Recurring meetings** are one event, so the series has one thread. Each time it is held is an
  **occurrence**: the hub keeps one row per occurrence (meeting, thread, the Calendar slot it
  belongs to, when it really started and ended, the Rooms it used, the note-taker, its state).
  When an occurrence starts, a divider card is posted in the thread (`15 NOV · WEEKLY PIPING SYNC ·
  STARTED 10:02`); when it ends, its recap card.
- **Before the meeting** invitees chat and share files in the thread. The Room's panel shows the
  thread's chat and files, so the agenda and drawings shared beforehand are there when it starts.
- **An occurrence is found** by the Calendar slot that is running, about to start (up to 60
  minutes early) or just ended (up to 60 minutes late); outside any slot, the Room is an occurrence
  of its own. A Room of the same meeting opened again within 15 minutes of the last one ending
  (everyone dropped, the host came back, the hub restarted) **resumes** that occurrence: one
  divider, one recap card (it updates in place).

### 2. The meeting chat with guests, saved

The meeting chat ("Everyone here", which browser guests read and write) is saved **as it is
said**, line by line, as messages in the thread, never at the end. A hub that restarts mid-meeting
loses nothing: the chat a guest or colleague sees when they come back is read from the thread.

- **Authorship.** A colleague's line is their own message. A guest's line is a message from the
  guest's meeting identity (`guest:…`, no office account) with their name kept beside it, shown as
  `Mr Rao · GUEST`. Two guests with the same name in one occurrence are `Mr Rao` and `Mr Rao (2)`.
- **What guests see** is only the meeting chat of the occurrence they are in, as before. What
  members write in the thread (the "Conversation" sheet) is never shown to guests.
- **Breakouts** share the meeting chat; each line saved from a breakout carries its label
  (`B2 · PIPING`).
- **Files from guests.** The guest page has Attach: the file is sent in chunks through the gateway
  and checked by the hub with the office's file rules (blocked types, the upload size, and at most
  25 MB from a browser) before it is stored and posted in the thread as the guest's line.
  Guests see the file's name in the chat; colleagues can open it.
- **End-to-end encryption.** Members' own Direct messages stay sealed. The meeting chat is never
  end-to-end encrypted (a browser guest holds no keys and the hub relays every line), so when a
  meeting's thread is an encrypted Direct conversation, its meeting-chat lines are stored in that
  Direct as plain lines (a colleague's line to everyone there too) marked with the open lock and
  the reason "said in the meeting chat, which guests from outside read". Nothing that was sealed is
  opened: what members write in the Direct itself (the *Members only* sheet) is sealed as before,
  and the office's "require encryption" rule still refuses plain Direct messages from members' apps.
  The meeting chat is the one exception, because it never was end-to-end encrypted. For such a thread the hub
  cannot read the members' messages, so **the recap is assembled on the PC**: the hub gives the
  occurrence, attendance, recordings, action points (owner, due and status; their text is the
  sealed message) and the time range; the app reads and decrypts that range of the thread itself.

### 3. Who can come back to it

- **Thread members**: invitees, everyone admitted to an instant meeting or personal room (as
  today), office members who attended a Calendar meeting's own thread, and anyone the organiser
  adds later.
- **Attendees who are not members** (let in from outside to a meeting held in a Space they are not
  in) do not get the Space. They can open the **recap** of the occurrence they attended, which
  then shows only what they could see in the meeting: the meeting chat and its files, the action
  points, attendance, and recordings shared with them (the Space's own messages, polls, Decisions
  and notes stay with its members). The files said in the meeting chat open for them.
- **Removed from the invitation:** before the meeting, they leave the meeting's own thread; after
  attending an occurrence, they keep it (they were there; records rules decide what stays). In a
  thread that is an existing conversation, membership of that conversation decides.
- **Guests** cannot come back after leaving. The organiser may send them the recap by email.
- **Records rules** apply unchanged: a thread is a conversation (Space or Direct retention, legal
  holds, compliance export). The recap is built from what is still there, so a purged or deleted
  message, file or action point never comes back through it; action points and saved chat lines
  are removed with their messages.

### 4. Action points

An action point is a message in the thread with a register entry: `AP-07` (numbered per thread,
so a series has one register), the task, an owner (a colleague, or a guest by name: `Mr Rao
(guest)`), an optional due date, and a status (open, done, dropped). Three ways to capture, all
ending in the same card:

1. **From chat.** A line starting `/action`, `/ap`, `AP:`, `Action:`, `→` or `->` (in the Room's
   chat or any thread's Dock) shows the parsed card above the composer as you type (owner and due
   underlined like Nib's words, `OWNER` and `DUE` captions). Enter logs it; the owner and date are
   chips to change before or after. `Ravi to send the revised GA by Fri` → owner Ravi, task "Send
   the revised GA", due Friday. Nib's name matching (`findPerson`) and date words (`by Friday`,
   `kal tak`, `20/11`) are reused.
2. **One key in the Room.** `A` (when not typing) or `Ctrl+Shift+A` opens the capture strip along
   the bottom of the stage: a ruled strip with the next number, the words, owner and due. The
   note-taker logs a point without leaving the stage; Escape closes it.
3. **Promote anything.** *Make an action point* on any message's menu (thread or Room chat, a
   guest's line too) and on a selection in a note.

Then:

- **The register.** A *Register* sheet tab in the Room's panel: 01 Agenda, 02 Action points (the
  ones brought forward from earlier occurrences first), 03 Decisions taken in this occurrence.
- **Owners learn at once**: one quiet notification, a To-do on their Desk (the card's message,
  filed as To-do, and a reminder on the due date at the start of the working day), and an item on
  their Nib day sheet given by the meeting's organiser (`source: meeting`). A guest owner gets none
  of these.
- **Done.** The owner (or the organiser, or whoever logged it) ticks it on the card, the
  register, the recap or their Desk; their Desk reminder and Nib item close with it, and ticking
  the Nib item done ticks the action point.
- **Changed later, from anywhere.** The pencil on a card (in the thread, the register or the
  recap), its words, or its state (`OPEN`, `DONE`, `OVERDUE`) opens the point as a dialog: its words
  (not for an end-to-end encrypted point, whose words are its message), its owner (the thread's
  people; the organiser may pick anyone in the office, who is then added to the thread; or a guest
  by name), its due date, open or done, and *Drop it*. Saved to the hub (`ap.update`), which tells
  everyone in the thread (`ap.updated`): the card, the register, the recap and its card's counts
  follow. Revised words win over the card's message (shown under it with a `REVISED` tag in the
  thread) until the message is edited again. A save that changes nothing changes nothing.
- **Who may change it**: its owner, whoever logged it, the meeting's organiser, and the office's
  owners and administrators (`mayChangeAction` in `@dex/core`, enforced by the hub; each point
  names its organiser so the app greys out what someone may not change and says why). Everyone
  else in the thread reads it.
- **Its history**: the dialog lists who logged it and every change since (words, owner, date,
  done or open, dropped; a tick on a Nib day sheet too), by name and time, from the hub
  (`ap.history`, the `ap_history` table; purged with its message). Changes also go to the office
  audit log (`meeting.actionChanged`, `meeting.actionStatus`).
- **Overdue** points are reminded once a working day, within working hours (Nib's workdays,
  between the day's start prompt and the wrap-up), one grouped message per person listing all
  theirs, never one ping each, and not while they are on leave.
- **Recurring meetings** carry open points forward: the next occurrence's register and recap list
  them at the top, *Brought forward*, until they are done or dropped. (Any meeting held again in
  the same thread does the same: an instant meeting's Space, a conversation's Room.)

### 5. The recap

When an occurrence ends a **recap card** is posted in the thread: a title block (title, date,
time, duration, drawing number `MTG-482913207-03`) over a ruled line of counts (people, files,
action points open and done, decisions). It opens the **recap sheet**, drawn as a drawing's title
block and register:

`01 ATTENDANCE` (who attended and for how long, joins summed, two devices counted once; who was
invited and absent) · `02 RECORDING` (with chapters, once processed) · `03 ACTION POINTS` (owners,
due, status, progress as a dimension line; brought forward first) · `04 DECISIONS` · `05 FILES`
(each with a link to its message) · `06 POLLS` (results) · `07 NOTES AND BOARDS` (notes and
whiteboards changed during it) · `08 AGENDA` (ticked or not reached) · `09 CHAT` (collapsed,
searchable, paged for long meetings; deleted messages are not shown).

**Reach it from** the card in the thread, the Calendar (an event opened after it happened shows
its recap), the Meet lens (Recent meetings: Recap) and search (the chat and files are messages).
Everything the recap opens is drawn above it: an action point's dialog, a confirmation, the
recording player and the toasts that answer a click. *In the thread* (on each action point, file
and chat line) and *Open the thread* close the recap and open the thread at that message, folding a
Room on screen into the title bar; a thread no longer on the device says so. Esc closes what is on
top first (a menu or dialog), then the recap.
**Copy recap** puts plain text on the clipboard; **Send by email** builds an `.eml` draft
(`packages/core/src/eml.ts`) with the parts the organiser ticks (for guests, for example, only the
action points and files) and the addresses typed.

### 6. Other basics

- **Agenda** with time boxes, edited in the Register before or during the meeting and ticked off
  as it goes; the item running is shown on the stage's title block with its time left.
- **Joined late? Catch up.** Coming in more than three minutes after the start, a small card
  says what you missed: lines of chat since it started and the action points so far.
- **Note-taker.** The host gives the role from a person's menu (`NOTE-TAKER` tag); the recap
  names them.
- **Files** open in the app's viewer from the panel (PDFs in the PDF viewer).
- **Pins** work in the thread as in any conversation.
- **Breakout rooms**' chat is labelled by breakout in the main thread (above).

### 7. Edge cases

| Case | What happens |
| --- | --- |
| Never started | No divider or recap. The Calendar shows the event as not held; chat in the thread stays; open action points carry to the next occurrence. |
| Ended with nobody else joining | A recap is still posted when anything was captured (chat, files, action points); otherwise only the divider. |
| Started early | Up to 60 minutes before its slot it belongs to that slot. |
| Host left and came back | Same Room, same occurrence; the host rule is unchanged. |
| Everyone dropped, back within 15 minutes | The occurrence resumes; one recap, updated. |
| Hub restarted mid-meeting | Chat was saved as said; attendance as people came and went. The Room reopens under the same occurrence; an occurrence nobody returns to is closed 15 minutes later with its recap. |
| Two devices for one person | Attendance merges them; capture is idempotent (client ids); notifications go to the person. |
| Removed from the invitation | See §3. |
| Cancelled | The thread stays, with a *Cancelled* card; its recaps and action points stay. |
| Rescheduled | Same event, same thread; occurrences follow the new time. |
| "This and following" | The Calendar edits a series as a whole; a split series made later keeps the conversation, so the thread continues. |
| Very long meetings, many files | The chat in the recap is paged (200 at a time); files and attendance are listed in full, ruled; the Room's saved chat keeps the last 200 lines in memory. |
| Guest name collision | `(2)` within the occurrence. |
| Deleted messages and files | Not in the recap; an action point whose message is deleted is dropped from the register. |
| Edit window | Saved chat lines follow it like any message; editing a card's text edits the action point. |
| Retention purge | Messages go with their action points and chat records; the recap is built from what is left. |
| Offline clients | The thread syncs like any conversation; action point changes arrive as message updates. |
| Encrypted Direct | See §2. |
| Hindi and Tamil | Every string translated; the parser reads English words and the Hindi words Nib already reads. |
| Phone | The register, capture strip and recap sheet fit 390 px. |

### 8. Where it lives, and how it was tested

- **Hub** (`apps/hub/src/meet-threads.ts`): tables `meet_threads`, `meet_occurrences` (with
  `meet_occ_rooms`), `meet_lines` (who said a saved meeting-chat line: a guest's name, the
  breakout), `meet_cards`, `action_points` and `meet_agenda`. The Rooms call it as a Room opens,
  as each meeting-chat line is said (`room.chat` saves before it sends, so a line the office's
  data-loss rules block is refused) and as a Room ends; `room.chatLog` reads the occurrence's chat
  from the thread. Messages carry `meetCard`, `actionPoint` and `meetLine` (Messaging's view
  extras); retention's purge removes them with their messages. Ops: `meet.thread`, `meet.recap`,
  `meet.recapChat`, `meet.recapFor`, `meet.noteTaker`, `ap.create`, `ap.update`, `ap.list`,
  `agenda.get`, `agenda.set`, `agenda.tick`; events `ap.assigned`, `ap.updated`,
  `meet.occurrence`, `agenda.updated`. Guest files: `file` and `fileChunk` frames from the guest
  page (36 KB chunks under the gateway's 64 KB frame limit), `fileDone` back.
- **Calendar**: saving a meeting makes its thread and keeps its members in step with the
  invitations (`eventSaved`); cancelling posts the card (`eventCancelled`). Nib: items with
  `source: meeting`, and ticking one done ticks the action point. Desk: the card filed as To-do and
  a reminder on the due date at the start of the working day.
- **Tests**: `apps/hub/test/meet-threads.test.ts` (an injected clock: the thread and pre-meeting
  chat, guests' lines and files with blocked types, name collisions, the cards and the recap, who
  may read it and removed invitees, recurring occurrences and points brought forward, the action
  point lifecycle with Desk and Nib, overdue reminders only in working hours and once a day, a hub
  restart mid-meeting and an occurrence nobody returns to, retention) and
  `packages/core/test/meet-threads.test.ts` (the words that start an action point, owner, task and
  due from words, working hours, the recap as text and as an email draft). End to end:
  `apps/desktop/e2e/meetrecap.mts` with the real gateway (`wrangler dev`) and a browser guest.

## Transcripts and minutes

Delivered December 2026. Meetings are written down on the office's own PCs; nothing said is sent outside the office to be written.

### 1. Who writes what
- Each desktop app turns its own person's microphone into text with a speech model that runs on that PC (`apps/desktop/src/main/speech.ts`, an Electron utility process running transformers.js on the native ONNX runtime). A muted microphone is silence, so nothing is written.
- People with no desktop app (browser guests, phones) are written by one desktop in the Room, the scribe: of the devices that write, the one with the lowest device id (`speech/meeting-voices.ts`). Another takes over when it leaves.
- The models (`shared/speech-models.ts`): Moonshine Base ships with the app (67 MB, English, about 0.11 s per second of speech on an office PC's processor). Cohere Transcribe, Whisper large-v3-turbo, Whisper small and base.en, and Moonshine Tiny download once from Preferences ▸ Speech. Parakeet was tried and left out: its output in this runtime ran words together.
- Speech is cut where the speaker pauses (`speech/segment.ts`, 0.7 s of quiet, at most 20 s, cut at the quietest moment). Vocabulary (the office's list, each person's own, colleagues' names) puts names the office's way (`core/vocab.ts`).
- Two people in one cabin: each PC hears both voices. The same words from another person at the same moment are kept once, the fuller line (`meet-transcript.ts`, `bleed`).
- The stage says whether the meeting is written down, beside the meeting's kind (`meet/Captions.tsx`, `WrittenTag`): WRITING (this PC writes its person's voice), LOADING SPEECH MODEL, WRITTEN BY ANOTHER PC, NOT WRITING (the speech model did not start; the reason is in the tag's tooltip and in the captions strip, and it is tried again every 20 seconds), or NOT WRITTEN DOWN (an encrypted Direct call, or the office turned it off). There is no switch for participants. Until 8 December 2026 it was invisible, and the installed app's speech model never loaded (the ONNX runtime in `resources/ort` was not found by the model's process; only the built app found it, through the repository's `node_modules`), so no meeting was written and nothing said so. `e2e/packaged-meeting.mts` runs the packaged program to catch that kind of fault.
- Control room ▸ Policies ▸ Rooms shows the office model's latest job under "In use" (writing now, last written, or why it failed); a recap whose model minutes failed says why. Administrators turn it off for the office (Control room ▸ Policies ▸ Rooms). Encrypted Direct calls are never written down, unless everyone in one agrees to make it a meeting (below). Lines follow message retention and legal holds.

### 2. Minutes
- The rules (`core/minutes.ts`): fillers and false starts removed, sentences ranked (TextRank over TF-IDF plus decisions, work, numbers, concerns), topics from the agenda or from where the chair moves on ("let's start with…", "next is…") or where the subject changes, reworded as minutes ("Ravi will send…", "It was agreed…", "Meera raised a concern that…"), decisions said outright or a proposal others agreed to, open questions nobody answered.
- The office language model (`packages/core/src/llm.ts`, `apps/hub/src/meet-ai.ts`): llama.cpp's llama-server beside the hub runs an open model (default Gemma 4 26B-A4B at 2.7 bits with its MTP draft head, Apache-2.0; Qwen3 4B Instruct 2507 is still offered). It listens along: while a meeting is written down, the transcript so far is read into the model every few minutes (lines older than 30 seconds, after 40 new lines or 3 minutes), with the same question the end will ask, so the engine's cache holds the meeting and only the last lines are read when it ends. Then one answer for the whole meeting, and a check pass over it: was anything changed, reversed, cancelled or qualified later in the meeting, was anything said later left out, and is every commitment ("I will…") an action point? The model's context is 65,536 tokens, a meeting of about three and a half hours; a meeting longer than that less two answers is written part by part instead, and one meeting is listened to at a time. The prompt's title and people are kept as first read, so what the engine read stays reusable. The models are kept in the hub's data folder, or in another folder an administrator chooses (Control room ▸ Policies ▸ Rooms ▸ Models folder; the files move there). English minutes of a Hindi or Tamil meeting are checked against what was said in Hindi or Tamil: agreeing, saying no and dates ("बुधवार तक", "புதன்கிழமைக்குள்") count, and long meetings are cut into parts by tokens, not characters (an Indian script takes about twice the tokens per character). It answers JSON that must match a schema. Every item is checked (`core/ai-minutes.ts`): it must cite a transcript line whose words support it; people must be in the meeting or named in those lines; a date must have been said; "approved" needs agreement nearby, and a proposal someone said no to is never shown as approved. What fails is dropped and counted, except a decision or action point whose cited line is wrong (deep in a long meeting the model can cite 1725 for 1275): it moves to the one line in the meeting that says it, said by or naming its owner or proposer ("line corrected"), or, with none or more than one, is kept and shown "please check" with no date. The rules' minutes stay one click away and are what shows while the model writes or when it is off.
- A hub where nobody chose a model and that has only the former default, Qwen3 4B, goes on with it after the update: Gemma needs a 10.3 GB download and about 13.4 GB of memory while it runs (measured on a meeting of 4 minutes; 14.5 GB at 52,000 tokens), so an administrator chooses it under Control room > Policies > Rooms.
- The models can run on an office PC instead of the hub's (22 December 2026: DDS-026 has no memory to spare for Gemma). An administrator presses "Run the models on this PC" at that PC (Control room > Policies > Rooms); no other PC can be chosen from afar. The hub sends its questions over the connection that PC's app already holds (`apps/hub/src/model-pc.ts`, `apps/desktop/src/main/modelpc.ts`), so no port is opened, and only over the office network, never through the internet gateway. The app runs the same engine (`packages/core/src/llm.ts`), which starts only when the model fits in the free memory: it waits up to 30 minutes for that, then the rules' minutes stand. Model files already in the chosen folder are checked, not downloaded again. A PC that drops off for less than two minutes loses nothing; while it is off, the rules write the minutes. Search by meaning stays on the hub.
- What the checks accept beyond the exact words (`packages/core/src/ai-minutes.ts`, 21 December 2026, from a spoken English, Hindi and Tamil meeting on the packaged app): weekdays and due dates said in Hindi or Tamil; "I will" in any of the three makes the speaker the owner when nobody is named; an owner whose name was written one letter off ("Rabi" for Ravi); a line number the model wrote into its text is taken out.
- Action points said aloud reach the host, co-hosts and note-taker as cards to log or dismiss; in the recap anyone in the thread can.
- Lines can be deleted from a saved transcript (anyone their own words; the organiser, note-taker and administrators any); the minutes are written again from what is left, and the deleted words leave the decision drafts and records that quoted them (the decision itself stays).

### 3. Measured
11 December 2026 (`Q:\_Claude_Work\llm-bench`): the hub's own prompt, schema and checks on three piping-office meetings with known answers (8 decisions, 9 action points, 6 traps: a turned-down proposal, a person only mentioned, an action with no date), on an office PC's processor with no graphics card used, 4 threads.
- **Gemma 4 26B-A4B, IQ2_M (10.0 GB) with its MTP draft head (0.25 GB)**, flags `-t 4 -fa on -lm none --prio -1 --poll 0 --spec-type draft-mtp --cache-ram 0 --ctx-checkpoints 8`: perfect on all three (8/8 decisions with proposer and approver, 9/9 action points with owner and date, 6/6 traps). 28 tokens a second reading, 5.8 writing; the three meetings in 8.8 minutes, about 30% faster than Qwen3 4B. 12.9 GB of memory while writing (14.6 GB with parts of 4,500 tokens). Chosen.
- Whole meetings, read along and checked (same PC, i7-6700 with 24 GB; results `whole*-g26-iq2m`): a 1-hour meeting (about 16k tokens) in English, and in Indian English with the check pass, was perfect, and its storyline held ("20th December not achievable even with more manpower", "till 8th January", 3-inch drains cancelled for 2-inch). The minutes came about 15 minutes after the end (first answer 8, check pass 7); reading along took 11 to 20 minutes of the engine's time during the meeting. A 3-hour meeting (about 52k tokens): storyline right in both; 25 to 28 minutes after the end (writing slows to 1.5 tokens a second that deep); about 60 minutes of engine time spread over the 3 hours. Memory 13.4 GB at 1 hour and 14.5 GB at 3 hours, only with `--cache-ram 0 --ctx-checkpoints 8`: the defaults (8 GB of old prompts kept, 32 checkpoints) took it to 18.7 GB. The engine reuses what it read while the prompt only grows at its end (b12662). The hub PC, DDS-026, is getting a second memory stick (dual channel), so expect it a little faster.
- Without the check pass's sentence on commitments, "I will complete the stress reports by Thursday" landed in a topic, not an action point, in 2 of 4 runs (in the re-run the first answer already had it, so the sentence is not proven to be the fix; it is kept). Deep in the 3-hour meeting the model cited line 1725 for 1275 ("Deepa: I will send the extension request to client today"), which the line check then dropped: hence "line corrected" and "please check".
- Tokens: English 12,000 characters came to about 3,650; Tamil 12,000 characters to 5,510 (with the system prompt and people). The hub's estimate (0.3 a character for Latin script, 0.55 for others) is on the safe side.
- Later, after its own benchmark: a check pass that returns only its corrections, applied by the hub, would about halve the wait (about 8 minutes after a 1-hour meeting, 15 after 3 hours).
- Qwen3 4B Instruct 2507 (the default until then): 5/8 decisions and 2/6 traps.
- Gemma 4 12B: also perfect, but 10.8 GB and 3.8 tokens a second. 1-bit copies of the 26B: 0/3. MiniCPM5 and others failed the turned-down proposal.
- Earlier (December 2026, an i7-6700): Gemma 3 1B through transformers.js wrote 4.5 tokens a second and showed a rejected proposal as approved, so the language model runs on llama.cpp.

## A Direct call that becomes a meeting

Delivered December 2026. A call in a Direct conversation is not written down. People in one can change their mind: "Write it down" on the room sheet asks everyone else in the call, and when all agree the same call goes on as an instant meeting with its own meeting ID and Space. Nobody hangs up and no one's sound or picture stops.

- **Asking.** Any member of the office in the call asks (`room.write.ask`). Everyone else in the call sees "Priya asks to make this a meeting that is written down" with Agree and Not now (`room.write.answer`). One "Not now", or no answer from someone within a minute, leaves the call as it was: encrypted, not written down, and everyone is told who declined. The ask is refused when the office has turned writing off, or in anything that is not a plain call in a Direct conversation.
- **The switch.** When the last person agrees the hub makes an instant meeting (the asker hosts, the others in the call are co-hosts and members of its Space), moves the Room to it and opens a new occurrence that starts at that moment (`rooms.ts`, `writeDown`). The Room keeps its ID, so every connection stays. The Direct conversation gets its call record as if the call had ended there; the Room is no longer shown in it.
- **Nothing earlier is written.** No PC listens before the switch (`room.transcribe` is off until then), the hub keeps no line whose time is before it (`room.heard`), the occurrence starts at the switch, and the meeting chat of the Room starts empty for the meeting. What was typed in the call before stays where it was, in the Direct conversation.
- **Everyone sees it.** Each person gets a notice ("This call is now a meeting. From now it is written down."), the stage tag goes from NOT WRITTEN DOWN to WRITING, the kind from DIRECT to INSTANT, and the ID on the sheet becomes the meeting's own.
- **More people.** The meeting ID and link work like any meeting's (the lobby rule of the office applies). The ID the Direct call showed before the switch still leads to the same Room while it runs, in case someone copied it then. The host and co-hosts can also ring any colleague from "Ring someone"; someone rung comes straight in and joins the Space. Adding a third person does not by itself need the switch: in a Direct call that is not written down, "Ring someone" still moves everyone to a group Direct, which stays encrypted and unwritten. The switch is only for being written down, because that is the part each person has to agree to.
- **Afterwards.** It ends like any meeting: recap card in the meeting's Space, minutes by the office model (or the rules), heard action points, draft decisions, Office memory. There is no second pipeline. The register shows the first people from when they joined the call; the transcript starts at the switch.
- **Limits.** There is no way back to an unwritten call (leave and call again). The recap of the Direct call's own part lists no attendance, since the Room's register moved with it.

- **On a phone.** The phone app runs the same Room screen, so the ask, the prompt and the notices are the same there; a phone writes nothing itself, a desktop in the meeting writes its voice.

Tests: `apps/hub/test/write-down.test.ts`; end to end `apps/desktop/e2e/writedown.mts` and `writedown-phone.mts` (the prompt at a phone's size).

## Decision DNA

Delivered December 2026 (`apps/hub/src/decision-dna.ts`, `core/decisions.ts`, `meet/Decisions.tsx`).

- Every recorded decision has a permanent number, DEC-2026-001, counted per office per year, with what was decided, approved or turned down, who proposed and approved it, the meeting and the moment it was settled (the transcript lines), documents, the action points that carry it out (its implementation follows them: pending, in progress, done), and links to decisions on the same subject (same subject, replaces, conflicts). A decision replaced by a newer one shows as superseded; only a decision that stands replaces another (a proposal turned down or put off, linked the same way, changes nothing).
- Decisions in a meeting's minutes become drafts. Nothing gets a number until a member of the meeting's thread records it (the Record dialog lets them correct the words, the people, the action points and documents, and confirm links). Drafts appear a little after the minutes: each is first compared with earlier decisions. When the minutes are written again (asked for, or after lines were deleted) the drafts nobody answered are replaced; recorded and dismissed ones stay answered. If writing them again fails, the model's earlier minutes stand.
- Same subject: subject words (codes and numbers count more) find the closest earlier decisions; the office model, when on, says whether the new one is the same subject, replaces it or conflicts with it. Meetings that take a subject up again are noted on its decisions ("The subject over time").
- Who reads a decision: members of its thread, those who attended its meeting, and owners and administrators. Who changes one: whoever recorded it, the meeting's organiser, administrators. Links and "earlier decisions" only ever show decisions the reader may read, and a link can only be made to one its maker may read.
- Where: the recap's Decisions section, a decision's own page, the office register (search by words, number, person, meeting or document; filter by outcome or "being carried out"), and the Meet lens.

## Follow-up meetings

Delivered December 2026 (`core/followup.ts`, `apps/hub/src/meet-followup.ts`, `meet/FollowUp.tsx`).

- When a meeting's minutes are written, the hub works out whether a follow-up is needed: questions nobody answered, decisions left open, action points still open, agenda items not reached. If so, the original organiser alone is told (a notice and a toast), once.
- When: the series' own next meeting if one comes within three weeks (its agenda is prepared); otherwise the first time everyone needed is free (their Calendar, Zoho busy times included) in working hours on a working day (Nib's office days), after the earliest open action point falls due, else a week on; the meeting's own time of day first.
- Who: the organiser, the owners of open action points, whoever raised an open question or proposed a decision left open; guests among them are invited by email (the meeting's invitation with its .ics) once it is created.
- The agenda: the open action points to review, each decision left open ("Decide: …"), each open question ("Answer: …"), the agenda items not reached; half an hour to an hour.
- The organiser (or a co-host, or an administrator) changes any of it in the recap and creates it: a Calendar event in the same thread (so the previous minutes are a scroll away, and the register brings open action points forward by itself), or the agenda on the series' next meeting; or says it is not needed. Nothing is booked without them.

## Office memory (the Office Intelligence Graph)

Delivered December 2026 (`core/graph.ts`, `apps/hub/src/office-graph.ts`, `meet/OfficeGraph.tsx`).

- Ask about a subject ("FST isometric submission"): the hub gathers, from everything the asker may read, the meetings where it was discussed (a full-text index of every transcript finds the lines themselves), thread messages, decisions on it (by subject), action points, documents (shared files and those a decision names) and the people involved (who spoke, wrote, proposed, approved, owns).
- It is laid out in time order beside a graph of how it connects (the question in the middle; meetings; decisions and action points; documents and people), with what slipped (overdue, dates moved), what is still open (action points, decisions left open, questions from the minutes), the latest status (the newest standing decision and what happened since) and possible contradictions (decisions marked as conflicting, or two standing on the same subject with neither replacing the other).
- Every item opens where it came from: the recap at the meeting, the decision's page, the message in its thread, the file.
- With the office model on, "Write me an answer" writes a short answer from the sources found; every point must cite numbered sources whose words carry it, or it is left out (and counted).
- It opens from the Meet lens (Office memory), a recap (Office memory) and a decision's page (Everything on this subject).
- Words and meaning: a full-text index finds the words (stems, codes and numbers count); with the office model on, an embedding model on the same engine (nomic-embed-text v1.5, 146 MB, Apache-2.0) also finds lines and decisions that mean the subject in other words (cosine 0.52 or closer: measured answers scored 0.53 to 0.69, unrelated lines 0.49 and below). Lines and decisions are indexed a batch a minute in the background.

## Captions and live chapters

Delivered December 2026 (`meet/Captions.tsx`; the hub's `room.captions` and `room.caption`). Each person can turn on Captions on the stage, for their own PC only: the meeting's lines appear at the foot of the stage as the PCs write them (the latest line of each person speaking), and Chapters lists the subjects the meeting has moved through so far, from the minutes' own topic rules (what was said before captions were turned on is read from the transcript). It is remembered on that PC and starts off. Nobody else's screen changes, and the hub sends lines only to devices that asked. Speech models still download straight to each PC; a copy on the hub is for later, if an office needs it.
