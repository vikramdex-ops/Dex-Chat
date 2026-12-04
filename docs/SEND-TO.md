# Send to Dexterity Connect from Explorer

You can send files and folders from Explorer: right-click them and choose **Send to ▸ Dexterity
Connect**. The app comes forward with the share window already filled in. Pick the conversation or
person, add a line if you like, and press **Share**. Nothing is sent until you press Share.

Code: `apps/desktop/src/main/sendto.ts` (the shortcut), `apps/desktop/src/main/main.ts` (`linkIn`,
`routeDeepLink`, `app:takeShare`), `packages/core/src/share.ts` (`sendToPaths`, `sendToLink`,
`pathLine`, `parentFolder`; tested in `packages/core/test/sendto.test.ts`),
`apps/desktop/src/renderer/views/ShareDialog.tsx` (the window), `apps/desktop/build/installer.nsh`
(uninstall).

## What gets sent

| Sent from Explorer | In the message |
| --- | --- |
| A file or folder on a network share or a mapped drive | Its **path**, stored as UNC (`\\nas01\Project\…`) and shown to each reader with their own drive letter, like any share path. Never uploaded. |
| A file on this PC (`C:\…`, a USB drive) | **Attached** by default. The choice beside it can switch it to *Share the path (only on this PC)*. |
| A folder on this PC | Its path, marked as on this PC only. A folder is never uploaded. |
| Something that has gone (moved or deleted since) | Shown as *Not found* and not sent. |

- **Several items** go as one message: every path on its own line, quoted when it has a space,
  and every attached file with it.
- **Limit:** one message takes up to 25 items. With more, the window says so and offers **Send the
  folder's path instead**: the folder the items were selected in.
- Names with spaces, dashes or `&` (`X:\J123– DM-ACF PACKAGE\2- Piping\ACF_MB.pdf`) arrive whole.
  Explorer passes each item as an argument of its own, never as one command line to split.

## The app closed, or not signed in

The shortcut starts the app. The share window waits until the app is signed in to the office, then
opens. Links from other office tools (`dexconnect://share?…`) now wait the same way. Before this,
they were lost when the app was not yet signed in.

## The shortcut

- On Windows, each person's installed app keeps `Dexterity Connect.lnk` in their own Send to folder
  (`shell:sendto`, `%APPDATA%\Microsoft\Windows\SendTo`). It runs the app with `--share` and uses
  the app's icon.
- The shortcut is made the first time the updated app starts, and mended at each start if the
  app has moved.
- **Preferences ▸ Start-up and windows ▸ Show "Send to" in Explorer** turns it off, which removes
  the shortcut and keeps it removed. Turning the switch on brings it back.
- A shortcut deleted by hand comes back the next time the app starts while the switch is on.
- Development builds never make one.
- **Uninstalling** removes the shortcut from every profile on the PC that the uninstaller can reach.
  An update keeps it.

## Not built

- A right-click menu entry with a list of recent conversations. That needs a shell extension;
  Send to needs none.
- Sending from inside MicroStation or AutoCAD.
- Guests: Send to is part of the Windows app only.
