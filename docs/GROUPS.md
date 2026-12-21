# Group details: roles, settings and guests

Everything about a Space (a group, a project group, a meeting's chat) is in one dialog, **Group
details**, reached from the conversation's **"..."** menu and from the **People** sheet. Guests
from outside the office are invited from the same places, and from the Direct list.

Code: `apps/desktop/src/renderer/chat/GroupDetails.tsx` (the dialog, roles),
`apps/desktop/src/renderer/chat/SpaceGuests.tsx` (Invite a guest, the GUEST / CLIENT badge, the
guest roster, the guest's welcome), `apps/hub/src/messaging.ts` (`conv.update`, `conv.settings`,
`conv.transfer`, `conv.archive`, `conv.addMembers`, `conv.removeMember`, `conv.leave`),
`apps/hub/src/guests.ts` (`inviteToSpace`, `inviteDirect`, `staffOp`). Tests:
`apps/hub/test/groups.test.ts`, `apps/hub/test/spaceguests.test.ts`; the walk
`apps/desktop/e2e/groups.mts`. See also [`SPACE-GUESTS.md`](SPACE-GUESTS.md) and
[`REMOTE-ACCESS.md`](REMOTE-ACCESS.md).

## Roles

| Role | Who | May |
|---|---|---|
| **Owner** | Whoever made the Space, or was handed it | Everything an admin may; open or close the Space; archive and restore it; hand it to another member |
| **Admin** | Members the owner or another admin chose (the hub calls them moderators) | Rename, change the description and project number; add and remove people; make and unmake admins; who posts, who adds people; remove messages; invite guests when the office allows it |
| **Member** | Everyone else from the office | Read and write; add people unless the Space says admins only; leave |
| **Guest / Client** | Someone from outside, through an invite | Read and write in the conversations they were invited to; nothing else |

An administrator of the office (Control room ▸ People & roles) can do what an owner can in any
Space they are in. A guest or an integration is never an admin or an owner. The owner cannot be
removed by an admin. An owner who leaves hands the Space to its longest-standing admin, or, with
no admin, its longest-standing member from the office.

Every rule is checked by the hub; the app only hides what would be refused.

## What the dialog holds

- **Details:** name, description, **project number** and **Open / Closed**. The project number
  (`P-12513`, `J4410`) is a field of the Space on the hub (`conversations.project`,
  `Conversation.project`), set when the Space is made or here; a Space with one is a project group
  (`spaceKind.ts`). Only the owner opens or closes a Space.
- **People:** everyone with their role; *Add people*, *Make admin* / *Remove admin*, *Make owner*,
  remove.
- **Guests and open invites:** who is here from outside, until when and who invited them (*End
  access*), and invites not used yet (*Withdraw*).
- **Admin settings:** *Who can post* (everyone, or owner and admins: an announcements Space) and
  *Who can add people* (any member, or owner and admins).
- **Leave**, and for the owner or an administrator **Archive** / **Restore** and **Delete**.
  Archiving keeps the group in everyone's list, read-only. Deleting hides it for everyone; see below.

The conversation says what changed: added, removed, made an admin, a member again, the new owner,
renamed, description changed, opened, closed, archived, restored, and a guest brought in.

## Inviting someone from outside

**Invite a guest** is in the "..." menu, the People sheet and Group details of a Space (for its owner
and admins), and under the people picker of **New Direct conversation**.

- **To a group:** the guest sees that Space and its people.
- **To a one-to-one:** the guest gets a Direct conversation with each person chosen, and sees nobody
  else. Someone who is not an administrator must be one of the people chosen.
- The form: badge (**Client** or **Guest**), name, company, email, access for 7, 30 or 90 days, a
  note. The hub checks all of it. The code is for one person, can be used once within 14 days, and
  can be withdrawn.
- The result: the short code (office network), and, when access from outside is on, a long code for
  the app and a **browser link** to the web app. The browser link is given only when the office's
  meeting site is set up, because that site serves the web app.
- **Email:** Dexterity Connect does not send mail. *Write an email* opens the person's own mail app
  (`mailto:`) with the invitation written; *Copy invitation* copies it.
- People who are not administrators can invite unless the office turned it off: Control room ▸
  Policies ▸ Guests ▸ *Guests may be invited outside the Control room* (on by default since
  10 December 2026; an office that turned it off stays off). One-to-one invites follow the same
  policy. With it off they still see *Invite a guest*; the dialog says who can.

The guest joins in their browser, from the link; they are never asked to install the app. (**Join as a
guest or client, with an invite code** on the app's welcome screen is for staff testing an invite on
the office network.) They are badged **GUEST** or **CLIENT** beside their name in messages,
lists, the header and pickers, cannot browse Spaces or the Directory, and lose access when their
time is up or someone ends it.

## An owner's and an admin's powers end with their place in the group

- An owner who is **removed** by an administrator hands the group on by the same rule as when they
  leave (longest-standing admin, else longest-standing member from the office). Removing the owner is
  refused when only guests would be left.
- Having made a group is not ownership once you are out of it: the hub checks that the owner is in the
  group now (for a deleted group: was in it when it was deleted) and is from the office.
- Someone from the office who is **made a guest** (People & roles) stops being an admin of every group,
  and the groups they own pass on by the same rule. A group with nobody else from the office in it keeps
  no working owner; an administrator of the office looks after it.
- A guest's access to a group, and who may bring a guest in: `docs/SPACE-GUESTS.md`.

Tests: `apps/hub/test/space-powers.test.ts`.

## Deleting a group: hidden, never erased

*Delete this group* (the owner, or an office administrator who is in the group; never the Office
space) hides the group. It does not erase anything. An administrator who is not in a group cannot
delete it: deleting is not a way to read a group.

- It leaves every member's lists, search, mentions and notifications, and takes no new posts,
  invites or joins. Guests and clients lose it the way removal does.
- Every message, file, note, pin and the list of who was in it stays in the database. Retention and
  legal holds apply exactly as before: a held group stays held.
- **Deleted groups** (at the foot of the conversation list, and Control room ▸ Compliance): people
  from the office who were in it see the ones they were in; administrators see all of them. Each
  shows its name, project number, who deleted it and when, with **Open** (its messages and files,
  read-only) and, for its owner or an administrator only, **Restore** (back as it was, people
  included). **Open** is for people from the office who were in the group when it was deleted, an
  administrator among them; an administrator who was not in it sees the entry ("You were not in it")
  and may restore it for its people, without reading it. A guest or client never sees a deleted
  group, its messages or its files, and one whose access ended meanwhile is not restored with it.
  (An administrator's audited export, Control room ▸ Compliance, is a separate thing and unchanged.)
- Both actions are in the audit log (`conv.delete`, `conv.restore`).
- A deleted group keeps its name: a new group cannot take the same name while it exists.

On the hub (`apps/hub/src/messaging.ts`): `conversations.deleted_at`, `deleted_by` and
`deleted_members` (the `conv_members` rows as they were, put back on restore). The live
`conv_members` rows are taken out, so every membership check in the hub refuses the group without
knowing about deletion. Ops: `conv.delete`, `conv.restore`, `conv.deleted.list`,
`conv.deleted.messages`, `conv.deleted.files`. Tests: `apps/hub/test/deleted-groups.test.ts`.

## The project number, and Spaces from before it was a field

On first start after the update the hub fills the field once (`migrateProjects`): a number at the
front of a description (`P-12513 · Weekly review`) moves out of the description; a number in the
name, or further along in the description, is copied and the text is left as it was. Meeting chats'
hub-written topics are not read. Running it again changes nothing.

Apps from before the field ignore it and keep reading the name and description, so a project group
whose number is in its name looks the same to them. They do not show a number that is only in the
field. When such an app makes or renames a Space, the hub reads the number from the name it sent.

## Group controls: alerts, @everyone, pins, links, templates, join requests, quiet groups

Code: `apps/hub/src/groups.ts` (links, templates, join requests, Desk items, Control room list,
quiet groups, keywords), `apps/hub/src/messaging.ts` (`conv.notify`, the policies in
`conv.settings`, the @everyone and pin checks), `packages/core/src/groups.ts` (shared rules:
levels, keywords, link kinds, the built-in templates). App: `chat/groupRules.ts`,
`chat/GroupLinks.tsx`, `chat/GroupTemplates.tsx`, `views/DeskGroups.tsx`, `views/GroupsAdmin.tsx`.
Tests: `apps/hub/test/group-controls.test.ts`; the walk `apps/desktop/e2e/group-controls.mts`.

Every rule below is enforced by the hub; the app hides only what the hub would refuse. Guests gain
no new list or tool: no templates, no Find Spaces closed groups, no Desk ▸ Groups, and in the links
bar only the links marked for them.

| Control | Where | Who | Default |
|---|---|---|---|
| **Notify me**: Everything / Mentions and replies only / Nothing | Hush menu (Switchboard row, the Pane's "..." menu); just for you (`conv_members.notify`) | Each member | Everything |
| **My keywords** (up to 20) | Preferences ▸ Notifications | Each person (`notify_keywords`) | None |
| **Who can @everyone** | Group details ▸ Admin settings (`conversations.mention_policy`) | Owner and admins | Anyone; new project groups: owner and admins |
| **Who can pin** (and unpin) | Group details ▸ Admin settings (`pin_policy`) | Owner and admins | Anyone |
| **Group links** (up to 10) | The bar under the header; "Group links..." in the "..." menu (`conv_links`) | `link_policy`: owner and admins, or anyone from the office | Owner and admins |
| **Templates**, **Duplicate this group**, **Save as a template** | New Space ▸ Start from; Group details ▸ Admin settings (`group_templates`) | Anyone from the office starts from one; owner and admins save and duplicate | Four built in |
| **Findable by name** (closed groups) | Group details ▸ Details (`conversations.findable`) | Owner | Off (hidden) |
| **Join requests** | Find Spaces ▸ Closed groups; Desk ▸ Groups (`join_requests`) | Office staff ask; owner and admins answer | - |
| **Control room ▸ Groups** | Control room (`admin.groups.*`) | Office administrators | - |
| **Quiet groups** | Control room ▸ Policies (`policy_quiet_groups`, `policy_quiet_group_days`; `group_suggestions`) | Office administrators turn it on; the owner answers | Off; 90 days (30 to 730) |

- **Alert levels** filter alerts only (sound, pop-up, taskbar flash, phone and browser push); the
  unread count still counts every message. At *Mentions and replies only* an @ of you, @everyone, a
  reply to your message and one of your keywords alert; at *Nothing*, nothing does. Hush still
  silences everything but an @ of you. Keywords match whole words or phrases, any case.
- **@everyone** in a group that keeps it to its owner and admins is refused by the hub (send, edit
  that adds it, forward). The Dock does not offer it there; typed anyway, it stays plain words. An
  edit keeps an @everyone the message already had. Integrations are not limited.
- **Links**: a share path (`\\server\share\...`, or this PC's mapped letter, kept as the share path)
  opens like a share-path card; `https://` and `dexconnect://` open as links. Removing a link hides
  it (`removed_at`); nothing is erased.
- **Templates** carry open/closed, who posts, adds people, @everyone, pins and links, the links bar
  and starter notes (pinned when the group is made). Never messages, people or guests. Built in:
  Project group, Discipline team, Client or consultant channel, Announcements. A saved template is
  removed (hidden) by whoever saved it or an administrator; the built-in ones stay.
- **Duplicate** copies the same, plus the office members only when asked; never guests.
- **New Space with a project number** lists the groups with that number the person may know of
  (theirs, open ones, findable closed ones) to open, join or ask to join, and offers the office
  people of the groups they can see as a starting list.
- **Join requests**: a findable closed group shows its name, project number and head count, never
  its contents. One open request per person; it can be withdrawn. The answer is posted in the group
  (`added` with `why: joinApproved`, or `declined`) and the person is told (`group.join.answered`).
  Clients one version older show the `declined` notice with the generic "changed" text.
- **Control room ▸ Groups** shows facts only (owner, people, guests, last message, archived); an
  administrator reads a group only by being in it. Archive and restore post a notice in the group;
  *Put it on their Desk* asks the owner to look at it.
- **Quiet groups** never archive or delete anything by themselves. The owner gets *Archive this
  group?* once per quiet period; *Keep it* means it is not asked about again for as long.
