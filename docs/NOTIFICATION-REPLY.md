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
