# Reply from the notification

On Windows, a notification for a new message has a reply box with **Send**, and a **Mark read**
button. You can answer a short message without bringing Dexterity Connect forward.

Code: `apps/desktop/src/main/main.ts` (`notify`, the fixed toast activator), `apps/desktop/src/renderer/alerts.ts`
(when a box is offered), `apps/desktop/src/renderer/chat/store.ts` (`replyFromNotification`,
`markReadUpTo`), `apps/desktop/src/renderer/chat/deliver.ts` (the retry and read rules; tested in
`apps/desktop/test/notify-reply.test.ts`).

## What it does

- **Which notifications get it.** Every message notification: Directs, groups, mentions and Space
  messages that notify you. Reminders, calls and other notices do not.
- **Where the reply goes.** The reply is an ordinary message in that conversation. If the message
  was in a side-track, the reply goes in the same side-track. Replying also marks the conversation
  read up to that message.
- **Encryption.** The reply is written by the app's own send path, the same one the message box
  uses. An end-to-end encrypted Direct is sealed exactly as if you had typed it in the app.
- **The app stays where it is**, in the tray or behind other windows.
- **Mark read** marks the conversation read up to that message, without opening the app.
  Messages that came after it stay unread.
- **Answering from the Action Center.** The app keeps its last 50 message notifications, so they
  can still be answered after they have gone to the Action Center. A fixed toast activator
  (`app.setToastActivatorCLSID`) routes the reply back to the running app.

## When it is not offered

- **With Preferences ▸ Notifications ▸ "Show message text in notifications" off**, notifications say only "New
  message" and have no reply box. Mark read stays.
- **When the app is not running**, nothing shows a notification, so there is nothing to answer.
- **Other systems:** macOS and Linux show notifications as before. Android has its own reply
  action.

## When the hub is away

- **An ordinary send** tries three times and is then marked *Not sent*, with Retry in the
  conversation.
- **A reply from a notification** does not give up. Nobody is looking at the conversation to press
  Retry, so the app keeps it waiting. You get one notification: "Will send when the office hub is
  back".
- The reply goes when the hub is back, as long as the app is still running.

## To test by hand

On a Windows 10 PC and a Windows 11 PC:

1. Have someone send you a Direct while the app is in the tray.
2. Type in the notification's box and press Send.
3. Check that the reply appears in the conversation, sealed.
4. Repeat with a side-track message, with "Show message text in notifications" off, and with Mark read.

Desktop automation cannot type into a Windows notification. A throwaway test app confirmed that
Windows accepts the notification with its reply box and action; the typed reply reaching the app
still needs this check by hand.

## Not built

- Reactions from the notification.
- A reply that waits survives only while the app is running. If the app is quit before the hub is
  back, the reply is lost.
- Replying from Android notifications.
- macOS.

## What a notification says, and what stays after it

- **Every kind of message has words** (`apps/desktop/src/renderer/chat/message-summary.ts`): a shared file
  ("Shared a file: Local Element Forces.xlsx · Excel workbook · 56 KB"), several files, a picture (shown in
  the notification when it downloads within 2 seconds and is under 5 MB), a voice note or recording with its
  length, a poll, form, decision, a Nib card, a meeting card, an action point, a shared message. A message
  with nothing else to say reads "Sent a message"; a notification is never blank. The title says who and
  where: "parthiban.M in Piping FST Iso Extraction", "… mentioned you in …", "· 3 new".
- **One notification per conversation.** Each carries the conversation as its Windows tag, so the next one
  replaces it in the Action Center; it is taken away only when the conversation is read.
- **Taskbar and tray** (`renderer/attention.tsx`): the overlay shows the count of unread Direct messages and
  mentions (1 to 9, 9+) on the amber "needs you" tile; the button flashes until the window is in front when a
  Direct message, a mention or a file arrives. The tray icon gets an amber mark and its tooltip says
  "Dexterity Connect - 3 unread (2 from parthiban.M, 1 in Office)" (no names with message text hidden).
- **One reminder** after 5 minutes away (Preferences: off, 5, 15 or 30 minutes) if Direct messages or
  mentions are still unread: once per batch, held during No interruptions, quiet hours and Rooms.
- **While you were away**: back after a minute or more, a list of what arrived by conversation, with Mark all
  read (Preferences can turn it off).
