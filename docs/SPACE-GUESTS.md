# Invite a guest from a Space

A project's lead or engineer can bring a client or consultant into the project's Space without going
through an administrator. The guest sees that Space and its people, nothing else in the office.

Code: `packages/core/src/spaceguests.ts` (the choices and the invitation text), `apps/hub/src/guests.ts`
(`inviteToSpace`), `apps/hub/src/policies.ts` (`spaceGuestInvites`),
`apps/desktop/src/renderer/chat/SpaceGuests.tsx` (the dialog and the guest's welcome). Tests:
`apps/hub/test/spaceguests.test.ts`, `packages/core/test/spaceguests.test.ts`.

## The setting

The setting is **Control room ▸ Policies ▸ Guests ▸ Guests may be invited outside the Control room**.
It is on unless an administrator turned it off (the default changed on 10 December 2026; an office
that had turned it off stays off). One-to-one guest invites follow the same setting.

- **Off:** only office administrators invite guests, from a Space or from Control room ▸ Guests.
- **On:** guests are invited by office administrators, a group's owner and its admins, department and
  team heads, and people ticked *May invite guests* in People & roles. Other staff cannot.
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

- The browser link is shown once. Guests join in their browser only, with that link; they are never
  asked to install the app (management ruling, 11 December 2026).
- **Copy invitation** copies text written for a client: who invited them, to which Space of which
  office, the link, that there is nothing to install, and how long it lasts.
- The link needs access from outside and the office's meeting site, which serves the browser page
  (*Guests with an invite, from anywhere*, [REMOTE-ACCESS.md](REMOTE-ACCESS.md)). Without them there
  is no link, so there is no invitation to copy: an administrator sets them up first (Control room ▸
  Outside the office).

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

## Who may invite a guest (owner's ruling, 10 December 2026)

Plain staff do not invite guests. Inviting a guest to a group, inviting one to a one-to-one, and adding
a guest who is already in the office to another group (*Add people*) all need the same standing:

| Who | To a group | To a one-to-one |
|---|---|---|
| Administrators of the office (owner, admin) | any group they are in | yes |
| A group's owner and its admins | that group | yes |
| Someone ticked **May invite guests** (Control room ▸ People & roles) | any group they are in | yes |
| The head of a department or team in the Directory (Control room ▸ Directory) | any group they are in | yes |
| Everyone else | no | no |

- The office's switch (Control room ▸ Policies ▸ Guests) is the master switch: off, only administrators
  invite or add guests, whatever else a person is.
- Everyone else is not shown *Invite a guest*, and the hub refuses `guests.inviteToSpace`,
  `guests.inviteDirect` and `conv.addMembers` with a guest in it ("Guests are invited by ...").
- A one-to-one invite may still name colleagues as well as the inviter.
- Someone who makes a new group owns it, and so may invite guests to it: that follows from the rule.
- **Management, area and team leads and project engineers are ticked by hand for now.** An administrator
  ticks *May invite* for each of them (management: Fredrick and Deepak) in Control room ▸ People & roles.
  Dexterity One knows who they are, but the link to One (`apps/hub/src/onelink.ts`, PR 52) carries no role
  today. The place for it is ready: `Guests.inviterFromOne` in `apps/hub/src/guests.ts`. It needs, per
  person, One's role or designation, to be true for Area lead, Team lead, Project Engineer and Management.
- Code: `Guests.mayInvite` / `holdsInviteRight`; the app asks `guests.can` to decide what to show.
  Tests: `apps/hub/test/guest-access.test.ts`.

## Access is held per conversation

A guest's access is a set of grants (`guest_grants` on the hub), one for each group or Direct
conversation an invite covers. Each grant has its own end date and its own inviter.

- **An invite gives what it names and nothing else.** A guest who was here before and comes back with a
  new invite (on a new device, or the one that was signed out) gets that invite's group or one-to-one.
  Nothing from an earlier access returns.
- **Ending one access leaves the others.** *End access* in a group ends the guest's access to that
  group; in *Your one-to-one guests* it ends the one-to-ones you invited them to. Control room ▸ Guests
  ends all of it. Whoever invited them, the owner and admins of the group, or an administrator may end it.
- **When an access ends or its time is up** the guest leaves that conversation. Their messages and files
  stay, and the conversation is told ("... ended Ana's guest access", or "its time was up"). A Direct
  the guest started with someone they now share no group with ends too. When no access is left, they are
  out of every conversation, signed out on every device, and their notifications stop (the notification
  token and the browser/phone push subscription are forgotten; a push is also never sent to a device that
  may no longer sign in).
- **Time is kept by the hub**, on its timer (every 10 seconds), whether or not the guest signs in.
  The date itself holds between two turns of the timer: a guest whose time in a conversation is up can
  no longer send or read there or see it in their list (the membership check reads the grants, in the
  same statement, so nothing more is asked for people of the office), and that refusal brings the ending
  forward. Limits: a message someone else posts in those few seconds can still reach an open app of
  theirs; a Direct that stands on a group whose time is up ends at the timer's turn.
- **A second invite does not shorten or take over the first.** The Control room's list shows how long
  the guest's longest access runs. *Extend* there lengthens every access they hold now.
- **Adding a guest to another group** (*Add people*) makes a grant of its own, by whoever added them,
  ending when the guest's longest access does at that moment.
- **Guests of two companies** in one group read each other there, and that is all: a guest cannot start a
  one-to-one or a group chat with a guest of another company, nor write or call in one from before this
  rule (it can still be read). The company is what the invite says, in any capitals or spacing; a guest
  with none counts as another company. A group chat the office started with both works while someone from
  the office is in it.
- **Restoring a deleted group** does not bring back a guest whose access to it ended or ran out
  meanwhile. Someone from the office who was made a guest while the group was deleted comes back in it
  as a guest: not as its admin, and a group they owned passes on (as when an owner becomes a guest).
- **"May invite guests" is taken off** when the person is made a guest; made a member again, an
  administrator ticks it again.
- **Hubs from before this:** on the first start, a guest whose access is running gets a grant for each
  conversation they are in, with the date and inviter they had. A guest whose access had ended was still
  listed in their groups: they are taken out, and each group is told.
- **Meetings are no side door.** A guest on a Calendar invitation, named as the owner of an action
  point, or let in from a meeting's lobby joins the conversation behind it only when the person doing
  it may bring a guest there (the same check as Add people), never once their access has ended, and
  with an access of its own that ends. Otherwise, and when they join by a meeting's ID with nobody
  bringing them, they are in the call and not in its Space. Every such path goes through one function
  (`ensureMember`), which holds the rule.
- **A new device is never taken for an existing guest.** The account name a computer gives proves
  nothing. A device the hub has not seen, registering with an invite under a guest's name, becomes a
  guest of its own with what that invite names, whatever name or email address the invite carries
  (nobody checks an address typed on an invite, so it proves nothing). A guest's own device comes
  back by its key. A guest invite never attaches a device to a staff account either: that is an
  ordinary new device, waiting for an administrator.
- **A device an administrator removed** does not come back on any invite, and while that guest still
  has access no fresh device under their name is let in on a code that is still open. A device the guest
  removed themselves does not count.
- **An ending is written whole or not at all** (grants, memberships, devices); if it fails the access
  stays due and the hub's timer tries again. What follows it (closing their connections, forgetting the
  notification token and push subscription) is owed from the same write (`guest_cutoffs`) and struck off
  only when done: if it fails, or the hub stops in between, the timer does it at its next turn.
- **The date in the Control room holds everywhere:** a guest in no conversation is signed out when it
  passes, and a conversation they are put in ends on it.

Known limits:

- An open code with several uses lets in anyone who holds it, as a new guest. Ending one guest does
  not withdraw it: withdraw the invite as well. (A device giving the ended guest's account name is
  refused, or kept out of what they were ended from, but a name is easily changed.)
- A guest on a new computer is always a new guest: same name, none of the earlier conversations.
  Add the new guest to the conversations they need. (Not built: putting a new device on an existing
  guest's account, waiting for an administrator's approval.)
- A guest who is signed in cannot use a second invite code from the same device: the app signs in
  with the device it has, and the code is never sent. Add them to the other group instead.
- An app from before this shows the access-ended note as "X removed Ana".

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
