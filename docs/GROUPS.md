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

- **Details:** name, description, **project number** and **Open / Closed**. The hub keeps no kind on
  a Space: a project group is a Space with a job number (`P-12513`, `J4410`) in its name or
  description (`spaceKind.ts`). The project number field writes it at the front of the description;
  when it is part of the name, renaming is how it changes. Only the owner opens or closes a Space.
- **People:** everyone with their role; *Add people*, *Make admin* / *Remove admin*, *Make owner*,
  remove.
- **Guests and open invites:** who is here from outside, until when and who invited them (*End
  access*), and invites not used yet (*Withdraw*).
- **Admin settings:** *Who can post* (everyone, or owner and admins: an announcements Space) and
  *Who can add people* (any member, or owner and admins).
- **Leave**, and for the owner **Archive** / **Restore**. Archiving makes it read-only; nothing is
  deleted. There is no delete: a Space's messages fall under the office's retention and legal holds
  (Control room ▸ Compliance).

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
- People who are not administrators can invite only when the office allows it: Control room ▸
  Policies ▸ Guests ▸ *Space admins may invite guests to their Space* (off by default). With it off
  they still see *Invite a guest*; the dialog says who can.

The guest joins from the browser link, or in the app: **Join as a guest or client, with an invite
code** on the welcome screen. They are badged **GUEST** or **CLIENT** beside their name in messages,
lists, the header and pickers, cannot browse Spaces or the Directory, and lose access when their
time is up or someone ends it.
