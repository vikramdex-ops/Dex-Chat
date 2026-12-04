# Follow Windows focus

On Windows, Dexterity Connect can follow Windows **Focus assist** (Windows 10) or **Do not disturb** (Windows 11).
While it is on, you show as **No interruptions** with the note "Focus on this PC". When it ends, your status goes
back to what it was.

Turn it on in Preferences ▸ Notifications ▸ **Follow Windows focus**. It is off unless you turn it on (pilot).

Code: `apps/desktop/src/main/winfocus.ts` (reading Windows), `apps/desktop/src/shared/winfocus.ts` (what changes;
tested in `apps/desktop/test/windows-focus.test.ts`), the effect in `apps/desktop/src/renderer/App.tsx`.

## What it does

- **Either Focus assist setting counts.** Priority only and Alarms only both mean on.
- **Automatic rules count too.** Windows turns focus on by itself for a full-screen app, a game, a duplicated display
  or set hours, if those rules are on in Windows' settings. Connect follows that as well.
- **One way only.** Connect never changes Windows' setting.
- **A status you set yourself wins.**
  - If you already chose No interruptions or Unlisted, nothing changes.
  - If you change your status while Windows focus is on, yours stays when focus ends.
- **Locked PC.** Away still shows while the PC is locked, as before.
- **Timed status.** A status with an end time (for example Heads-down till lunch) comes back with that end time. If
  it ran out while focus was on, you come back as At my desk.
- **Turning the preference off** while focus is on puts your status back.
- **Restarting the app** while focus is on keeps what to go back to (it is kept on the PC for each office and
  account).
- Others see No interruptions, exactly as if you had set it.

## How it reads Windows

Windows has no documented API for the Focus assist state. The app starts a hidden PowerShell process that reads
the Windows notification state `WNF_SHEL_QUIETHOURS_ACTIVE_PROFILE_CHANGED` through `NtQueryWnfStateData` in
`ntdll.dll`. It checks every 1.5 seconds and tells the app only when the value changes. It needs no admin rights and
no native addon.

- The process runs only while the preference is on, and stops with the app. It also stops by itself if the app is
  gone.
- The first reading takes about 4 seconds after start-up (PowerShell compiles its small helper).
- If the process stops, the app starts it again up to three times, 30 seconds apart. After that it stays off until
  the app restarts. Your status is left as it is.
- The value read is the effective one: 0 off, 1 Priority only, 2 Alarms only.

## Checked

- Windows 10 Pro 22H2 (19045), without admin rights: a read once a second followed each change between Priority
  only, Alarms only and Off made in Settings. It also showed Alarms only while a full-screen rule was active.

## Not checked

- **Windows 11 Do not disturb.** The same state is expected but has not been tested. To test by hand:
  1. Turn on Follow Windows focus.
  2. Turn Do not disturb on from the notification centre. Within 5 seconds you should show No interruptions with
     "Focus on this PC".
  3. Turn it off. Your earlier status should come back.
- A reading that Windows refuses is treated as unknown and changes nothing.

## Not built

- Setting Windows focus from Connect.
- macOS Focus.
