# Invite a guest from a Space

A project's lead or engineer can bring a client or consultant into the project's Space without going
through an administrator. The guest sees that Space and its people, nothing else in the office.

Code: `packages/core/src/spaceguests.ts` (the choices and the invitation text), `apps/hub/src/guests.ts`
(`inviteToSpace`), `apps/hub/src/policies.ts` (`spaceGuestInvites`),
`apps/desktop/src/renderer/chat/SpaceGuests.tsx` (the dialog and the guest's welcome). Tests:
`apps/hub/test/spaceguests.test.ts`, `packages/core/test/spaceguests.test.ts`.

## The setting

The setting is **Control room ▸ Policies ▸ Guests ▸ Group owners, admins and chosen people may invite guests**.
It is on unless an administrator turned it off (the default changed on 10 December 2026; an office
that had turned it off stays off). One-to-one guest invites follow the same setting.

- **Off:** only administrators invite guests, from a Space or from Control room ▸ Guests, as before.
- **On:** a Space's creator and its moderators can invite guests to that Space. Members who do not
  moderate the Space never can.
- **Turned off later:** invites already made still work. New ones need an administrator.

## Making an invite

Open the Space ▸ **People** ▸ **Invite a guest**. The button sits next to *Add people*. It is shown
only to people who may invite, and never in Office or in an archived Space.

The form asks for:

- **Guest's name.** Required. It is kept so administrators know who each invite is for.
- **Company.** Optional.
- **Access for:** **7, 30 or 90 days**. 30 is the default, and nothing longer can be chosen from a
  Space.
- **Note for administrators.** Optional.

**Each invite:**

- is for **one guest**, to **this Space only**;
- has a code that can be used for **14 days**;
- starts the guest's days when they use the code.

**The result:**

- The code is shown once.
- **Copy invitation** copies text written for a client: who invited them, to which Space of which
  office, how to install Dexterity Connect (the public download link), the code, and how long it
  lasts.
- When the hub also gives a way in from outside the office (*Guests with an invite, from anywhere*,
  PR #20), the invitation leads with that browser link instead.

The app does not send anything. You paste the invitation into your own email or chat; sending
invites from the hub is parked.

## What administrators see

- Control room ▸ Guests lists every invite with its guest, company, maker, and the Space it was
  made from. Any invite can be **Withdrawn** there.
- The Audit log records each one as `guest.invite`, with `fromSpace`.
- A maker who later stops moderating the Space does not end their invites: they stay valid until
  they expire or an administrator withdraws them.

## The guest's first screen

When a guest first signs in to an office, they see **Welcome to `<office name>`**. The welcome shows:

- the app's logo;
- each of their Spaces with its topic and its people, each person with their role (*Started this
  Space*, *Moderator*, *Guest*) and their designation;
- what a guest can do:
  - write in the Space and its side-tracks;
  - message its people directly;
  - join calls and meetings, let in from the lobby;
- that a guest sees nothing else in the office and cannot send files.

The welcome is shown once per office on each device.

## Not built

- **An archived Space** takes no new invites. Guests already in it keep read-only access, as every
  member does, until their time runs out or an administrator ends it.
- **A Space marked "no guests":** the office has no such marking, so there is nothing to hide the
  button for.
- **The brand check** of the welcome screen against the Dexterity brand kit: the kit is kept on a
  drive this work does not use. The welcome uses the app's own logo and styles.
- **Inviting by email from the hub**, guests in Directs outside their Space, and one invite for
  several Spaces from a Space. Administrators can still invite one guest to several Spaces from the
  Control room.
