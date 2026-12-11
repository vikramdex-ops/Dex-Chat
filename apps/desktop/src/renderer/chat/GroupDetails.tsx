// Group details: everything about a Space in one dialog. Its name, description, project number and
// whether it is open or closed; its people with their roles (owner, admin, member, guest); adding,
// removing, making an admin, handing it over; guests and open invites; who posts and who adds people;
// leaving and archiving. The hub checks every one of these again (apps/hub/src/messaging.ts, guests.ts):
// what is hidden here is refused there.
import { useEffect, useState } from 'react';
import { JOB_ONLY } from '@dex/core';
import type { Conversation, PublicUser } from '@dex/core';
import { Avatar, Dialog, Icon, Segmented, ToggleRow, confirmAction, presenceFor, useToast } from '../ui.tsx';
import { jobCode, kindLabel, spaceKind } from './spaceKind.ts';
import { GuestBadge, GuestRosterList, InviteGuestDialog, offersGuestInvite, useInviteRights } from './SpaceGuests.tsx';
import { PeoplePicker } from './Pane.tsx';
import { DuplicateGroupDialog, SaveTemplateDialog } from './GroupTemplates.tsx';

export type GroupRole = 'owner' | 'admin' | 'member' | 'guest' | 'bot';

/** Someone's role in a Space: its owner, an admin, a member, a guest from outside, or an integration. */
export function groupRole(c: Conversation, u: PublicUser): GroupRole {
  if (u.role === 'bot') return 'bot';
  if (u.role === 'guest') return 'guest';
  if (c.kind === 'space' && c.createdBy === u.id) return 'owner';
  return c.moderators.includes(u.id) ? 'admin' : 'member';
}
const ROLE_WORD: Record<GroupRole, string> = { owner: 'Owner', admin: 'Admin', member: 'Member', guest: 'Guest', bot: 'Integration' };
const ROLE_ORDER: GroupRole[] = ['owner', 'admin', 'member', 'guest', 'bot'];

/** The role beside a name: Owner, Admin, or the GUEST / CLIENT badge; nothing for a plain member. */
export function RoleChip({ c, u }: { c: Conversation; u: PublicUser }) {
  const r = groupRole(c, u);
  if (r === 'guest') return <GuestBadge user={u} />;
  if (r === 'member' || r === 'bot' || c.kind !== 'space') return null;
  return <span className={`role-chip ${r}`}>{ROLE_WORD[r]}</span>;
}

export function GroupDetailsDialog({ c, users, meId, isAdmin, online, invite = false, onClose }: {
  c: Conversation; users: Map<string, PublicUser>; meId: string; isAdmin: boolean; online: Set<string>;
  /** Open straight on Invite a guest. */
  invite?: boolean; onClose: () => void;
}) {
  const toast = useToast();
  useInviteRights();
  const me = users.get(meId);
  const staff = !!me && me.role !== 'guest' && me.role !== 'bot';
  const owner = isAdmin || c.createdBy === meId;
  const manage = owner || c.moderators.includes(meId);
  const kind = spaceKind(c);
  const hubNamed = kind === 'meeting';
  const what = kind === 'meeting' ? 'chat' : 'group';
  const act = (p: Promise<unknown>, ok: string) => p.then(() => { toast(ok); return true; }).catch((e: Error) => { toast(e.message, true); return false; });

  // ---- details
  const code = jobCode(c);
  // a hub from before the project number was a field cannot keep one
  const hasField = c.project !== undefined;
  const [name, setName] = useState(c.name ?? '');
  const [topic, setTopic] = useState(c.topic ?? '');
  const [job, setJob] = useState(code ?? '');
  const [priv, setPriv] = useState(c.private);
  // someone else's change while this is open shows, unless I am in the middle of typing over it
  useEffect(() => { setName(c.name ?? ''); setTopic(c.topic ?? ''); setJob(jobCode(c) ?? ''); setPriv(c.private); }, [c.name, c.topic, c.private, c.project]); // eslint-disable-line react-hooks/exhaustive-deps
  const jobText = job.trim().toUpperCase();
  const jobOk = !jobText || JOB_ONLY.test(jobText);
  const nextTopic = topic.trim();
  const jobChanged = hasField && jobOk && jobText !== (code ?? '');
  const dirty = name.trim() !== (c.name ?? '') || nextTopic !== (c.topic ?? '') || priv !== c.private || jobChanged;
  const save = () => void act(window.dex.request('conv.update', {
    convId: c.id,
    ...(name.trim() !== (c.name ?? '') ? { name: name.trim() } : {}),
    ...(nextTopic !== (c.topic ?? '') ? { topic: nextTopic || null } : {}),
    ...(priv !== c.private ? { private: priv } : {}),
    // always sent to a hub that has the field, so a rename never guesses a number from the new name
    ...(hasField && jobOk ? { project: jobText || null } : {}),
  }), 'Saved');

  // ---- people
  const [adding, setAdding] = useState(false);
  // Opened straight on Invite a guest: open the invite form after Group details is in the page. Both portal to
  // the body, and mounted in the same commit the inner one lands first, under Group details, out of sight.
  const [inviting, setInviting] = useState(false);
  useEffect(() => { if (invite) setInviting(true); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [deleting, setDeleting] = useState(false);
  const [copying, setCopying] = useState<'template' | 'duplicate' | null>(null);
  const members = (c.members.map((id) => users.get(id)).filter(Boolean) as PublicUser[])
    .sort((a, b) => ROLE_ORDER.indexOf(groupRole(c, a)) - ROLE_ORDER.indexOf(groupRole(c, b)) || a.displayName.localeCompare(b.displayName));
  const candidates = [...users.values()].filter((u) => !c.members.includes(u.id) && u.role !== 'bot');
  const mayAdd = staff && !c.everyone && !c.archived && (manage || (c.addPolicy ?? 'everyone') === 'everyone');
  const setAdmins = (ids: string[], ok: string) => void act(window.dex.request('conv.settings', { convId: c.id, moderators: ids }), ok);
  const guests = members.filter((u) => u.role === 'guest').length;

  return (
    <Dialog title={`${kindLabel(c) ?? 'Group'} details`} onClose={onClose}>
      <div className="dialog-cols group-details">
        <p className="faint group-facts" aria-label="About this group">
          <span>{kindLabel(c)}</span>
          {code && <span className="code" translate="no">{code}</span>}
          <span>{c.everyone ? 'Everyone in the office' : c.private ? 'Closed: people are added' : 'Open: anyone in the office can join'}</span>
          <span>{members.length} {members.length === 1 ? 'person' : 'people'}{guests ? `, ${guests} from outside` : ''}</span>
          {c.archived && <span>Archived</span>}
        </p>

        <div>
        {/* ------------------------------------------------ details */}
        <section aria-label="Details">
          <div className="label">Details</div>
          {manage && !hubNamed ? (
            <form className="group-form" onSubmit={(e) => { e.preventDefault(); if (dirty && jobOk && name.trim()) save(); }}>
              <label className="label" htmlFor="gd-name">Name</label>
              <input id="gd-name" className="input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
              <label className="label" htmlFor="gd-topic">Description</label>
              <textarea id="gd-topic" className="input" rows={2} maxLength={240} value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="What this group is for" />
              {hasField && <label className="label" htmlFor="gd-job">Project number</label>}
              {hasField && <input id="gd-job" className="input mono" maxLength={10} value={job} onChange={(e) => setJob(e.target.value)} placeholder="e.g. P-12513" aria-invalid={!jobOk} />}
              {hasField && <span className="faint" style={{ fontSize: 12 }}>{!jobOk ? 'A project number is one to three letters and two to six digits, such as P-12513 or J4410.'
                : 'With a project number this is a project group, listed under Projects. Leave it empty for a plain group.'}</span>}
              {!c.everyone && (
                <>
                  <Segmented<'open' | 'closed'> label="Who can join" value={priv ? 'closed' : 'open'} onChange={(v) => { if (owner) setPriv(v === 'closed'); }}
                    options={[{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed', icon: 'lock' }]} />
                  <span className="faint" style={{ fontSize: 12 }}>{owner
                    ? 'Open: anyone in the office can find and join it. Closed: only the people added to it see it.'
                    : 'Only the owner changes whether the group is open or closed.'}</span>
                  {/* a closed group can be found by its name in Find Spaces: people ask to join, and see nothing inside */}
                  {c.private && owner && c.findable !== undefined && (
                    <>
                      <ToggleRow label="People in the office can find it by name and ask to join" checked={c.findable}
                        onChange={(v) => void act(window.dex.request('conv.settings', { convId: c.id, findable: v }), v ? 'Findable: people can ask to join from Find Spaces' : 'Hidden: only the people in it know it is there')} />
                      <span className="faint" style={{ fontSize: 12 }}>They see its name, project number and how many people are in it; never its messages. You and its admins answer from Desk ▸ Groups. Guests never see it.</span>
                    </>
                  )}
                </>
              )}
              <div className="row-actions"><button className="btn primary sm" disabled={!dirty || !jobOk || !name.trim()}>Save details</button></div>
            </form>
          ) : (
            <div className="group-read">
              <div><b translate="no">{c.name}</b></div>
              {c.topic && <div className="faint" translate="no">{c.topic}</div>}
              <div className="faint" style={{ fontSize: 12 }}>{hubNamed ? 'A meeting’s chat is named by its meeting.' : 'The owner and admins of this group change its details.'}</div>
            </div>
          )}
        </section>

        {/* ------------------------------------------------ leave, archive */}
        {c.kind === 'space' && !c.everyone && (
          <section aria-label="Leave, archive or delete" className="row-actions group-end">
            <button className="btn ghost danger" onClick={() => void confirmAction({ title: `Leave ${c.name}?`, body: c.createdBy === meId ? 'The group passes to its longest-standing admin, or member.' : undefined, confirm: 'Leave', danger: true })
              .then((ok) => { if (ok) void act(window.dex.request('conv.leave', { convId: c.id }), `You left the ${what}`).then((done) => { if (done) onClose(); }); })}>Leave this {what}</button>
            {owner && (c.archived
              ? <button className="btn" onClick={() => void act(window.dex.request('conv.archive', { convId: c.id, archived: false }), 'Restored')}><Icon name="archive" size={15} />Restore this {what}</button>
              : <button className="btn" onClick={() => void confirmAction({ title: `Archive ${c.name}?`, body: 'It becomes read-only for everyone until its owner restores it. Nothing is deleted.', confirm: `Archive this ${what}` }).then((ok) => { if (ok) void act(window.dex.request('conv.archive', { convId: c.id, archived: true }), 'Archived'); })}><Icon name="archive" size={15} />Archive this {what}</button>)}
            {owner && !hubNamed && c.project !== undefined && (
              <button className="btn ghost danger" onClick={() => setDeleting(true)}>Delete this {what}</button>
            )}
            {owner && <span className="faint group-end-note">Archive: stays in the list, read-only. Delete: hidden for everyone, nothing erased, can be restored.</span>}
          </section>
        )}
        </div>
        <div>
        {/* ------------------------------------------------ people */}
        <section aria-label="People">
          <div className="label">People · {members.length}</div>
          {(mayAdd || offersGuestInvite(c, me)) && (adding ? (
            <PeoplePicker users={candidates} online={online} onDone={(ids) => {
              setAdding(false);
              if (ids.length) void act(window.dex.request('conv.addMembers', { convId: c.id, userIds: ids }), 'Added');
            }} />
          ) : (
            <div className="row-actions" style={{ justifyContent: 'flex-start' }}>
              {mayAdd && <button className="btn sm" onClick={() => setAdding(true)}><Icon name="plus" size={15} />Add people</button>}
              {offersGuestInvite(c, me) && <button className="btn sm" title="A client or consultant from outside the office, to this group only" onClick={() => setInviting(true)}><Icon name="globe" size={15} />Invite a guest</button>}
            </div>
          ))}
          {staff && !c.everyone && !manage && (c.addPolicy ?? 'everyone') === 'moderators' && <span className="faint" style={{ fontSize: 12 }}>The owner and admins add people to this group.</span>}
          <div className="group-people">
            {members.map((u) => {
              const r = groupRole(c, u);
              const other = u.id !== meId;
              return (
                <div key={u.id} className="member-row">
                  <Avatar user={u} presence={presenceFor(u.id)} size="sm" />
                  <span className="sb-main">
                    <span className="sb-name"><span translate="no">{other ? u.displayName : `${u.displayName} (you)`}</span> <RoleChip c={c} u={u} /></span>
                    <span className="sb-preview">{[r === 'guest' ? u.company : null, u.title].filter(Boolean).join(' · ') || (r === 'guest' ? 'From outside the office' : u.account)}</span>
                  </span>
                  {c.kind === 'space' && !c.everyone && !c.archived && (
                    <span className="member-acts">
                      {manage && r === 'member' && <button className="btn ghost sm" onClick={() => setAdmins([...c.moderators, u.id], `${u.displayName} is an admin`)}>Make admin</button>}
                      {manage && r === 'admin' && <button className="btn ghost sm" onClick={() => setAdmins(c.moderators.filter((x) => x !== u.id), `${u.displayName} is a member again`)}>Remove admin</button>}
                      {owner && (r === 'member' || r === 'admin') && (
                        <button className="btn ghost sm" onClick={() => void confirmAction({ title: `Make ${u.displayName} the owner of ${c.name}?`, body: c.createdBy === meId ? 'You stay in the group as an admin.' : 'The owner now stays in the group as an admin.', confirm: 'Make owner' })
                          .then((ok) => { if (ok) void act(window.dex.request('conv.transfer', { convId: c.id, userId: u.id }), `${u.displayName} owns the group now`); })}>Make owner</button>
                      )}
                      {manage && other && (r !== 'owner' || isAdmin) && (
                        <button className="icon-btn" title={`Remove ${u.displayName} from this group`} aria-label={`Remove ${u.displayName} from this group`}
                          onClick={() => void confirmAction({ title: `Remove ${u.displayName} from ${c.name}?`, confirm: 'Remove', danger: true }).then((ok) => { if (ok) void act(window.dex.request('conv.removeMember', { convId: c.id, userId: u.id }), 'Removed'); })}><Icon name="x" size={14} /></button>
                      )}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* ------------------------------------------------ guests */}
        {staff && c.kind === 'space' && !c.everyone && (
          <section aria-label="Guests">
            <GuestRosterList scope={{ convId: c.id }} load={() => window.dex.request('guests.forConv', { convId: c.id })} users={users} meId={meId} rev={`${c.members.join()}|${inviting}`}
              heading="Guests and open invites" empty={offersGuestInvite(c, me) ? 'Nobody from outside the office is here. “Invite a guest” brings a client or consultant into this group only.' : undefined} />
          </section>
        )}

        {/* ------------------------------------------------ settings */}
        {manage && c.kind === 'space' && (
          <section aria-label="Admin settings" className="group-form">
            <div className="label">Admin settings</div>
            <Segmented<'everyone' | 'moderators'> label="Who can post" value={c.postPolicy} onChange={(v) => void act(window.dex.request('conv.settings', { convId: c.id, postPolicy: v }), v === 'moderators' ? 'Only the owner and admins post now' : 'Everyone can post')}
              options={[{ value: 'everyone', label: 'Everyone posts' }, { value: 'moderators', label: 'Owner and admins post' }]} />
            <span className="faint" style={{ fontSize: 12 }}>With “Owner and admins post”, the group is for announcements: others still reply in a message’s side-track.</span>
            {!c.everyone && (
              <>
                <Segmented<'everyone' | 'moderators'> label="Who can add people" value={c.addPolicy ?? 'everyone'} onChange={(v) => void act(window.dex.request('conv.settings', { convId: c.id, addPolicy: v }), v === 'moderators' ? 'Only the owner and admins add people now' : 'Any member can add people')}
                  options={[{ value: 'everyone', label: 'Any member adds people' }, { value: 'moderators', label: 'Owner and admins add people' }]} />
                <span className="faint" style={{ fontSize: 12 }}>Admins also rename the group, remove people and remove messages. Guests are invited by the owner and admins, and never become admins.</span>
              </>
            )}
            {c.mentionPolicy !== undefined && (
              <>
                <Segmented<'everyone' | 'moderators'> label="Who can @everyone" value={c.mentionPolicy} onChange={(v) => void act(window.dex.request('conv.settings', { convId: c.id, mentionPolicy: v }), v === 'moderators' ? 'Only the owner and admins can @everyone now' : 'Anyone here can @everyone')}
                  options={[{ value: 'everyone', label: 'Anyone @everyone' }, { value: 'moderators', label: 'Owner and admins @everyone' }]} />
                <span className="faint" style={{ fontSize: 12 }}>@everyone alerts every person here, also those who chose “Mentions and replies only”. New project groups start with the owner and admins.</span>
              </>
            )}
            {c.pinPolicy !== undefined && (
              <Segmented<'everyone' | 'moderators'> label="Who can pin" value={c.pinPolicy} onChange={(v) => void act(window.dex.request('conv.settings', { convId: c.id, pinPolicy: v }), v === 'moderators' ? 'Only the owner and admins pin and unpin now' : 'Anyone here can pin')}
                options={[{ value: 'everyone', label: 'Anyone pins' }, { value: 'moderators', label: 'Owner and admins pin' }]} />
            )}
            {c.linkPolicy !== undefined && (
              <Segmented<'everyone' | 'moderators'> label="Who changes the links" value={c.linkPolicy} onChange={(v) => void act(window.dex.request('conv.settings', { convId: c.id, linkPolicy: v }), v === 'moderators' ? 'Only the owner and admins change the links now' : 'Anyone here from the office changes the links')}
                options={[{ value: 'everyone', label: 'Anyone changes links' }, { value: 'moderators', label: 'Owner and admins' }]} />
            )}
            {!c.everyone && !hubNamed && c.links !== undefined && staff && (
              <div className="row-actions" style={{ justifyContent: 'flex-start' }}>
                <button className="btn sm" onClick={() => setCopying('duplicate')}><Icon name="copy" size={15} />Duplicate this group…</button>
                <button className="btn sm" onClick={() => setCopying('template')}><Icon name="grid" size={15} />Save as a template…</button>
              </div>
            )}
          </section>
        )}

        </div>
      </div>
      {inviting && me && <InviteGuestDialog c={c} me={me} onClose={() => setInviting(false)} />}
      {copying === 'template' && <SaveTemplateDialog c={c} onClose={() => setCopying(null)} />}
      {copying === 'duplicate' && <DuplicateGroupDialog c={c} onClose={() => setCopying(null)} onDone={onClose} />}
      {deleting && (
        <Dialog title={`Delete ${c.name}?`} onClose={() => setDeleting(false)}>
          <div className="dialog-cols group-delete">
            <section aria-label="What happens">
              <div className="label">It is hidden for everyone</div>
              <ul>
                <li>It leaves every list, search, mention and notification.</li>
                <li>Nobody can post in it, join it or be invited to it.</li>
                <li>Guests and clients lose it.</li>
              </ul>
            </section>
            <section aria-label="What is kept">
              <div className="label">Nothing is erased</div>
              <ul>
                <li>Every message, file and pin is kept, with the list of who was in it.</li>
                <li>People from the office who are in it can open it to read under Deleted groups.</li>
                <li>Its owner or an administrator can restore it, as it was.</li>
              </ul>
            </section>
          </div>
          <p className="faint" style={{ margin: 0, fontSize: 12.5 }}>To keep it in everyone’s list as read-only, archive it instead.</p>
          <div className="dialog-actions" style={{ justifyContent: 'flex-end' }}>
            <button className="btn ghost" onClick={() => setDeleting(false)}>Keep it</button>
            <button className="btn danger" onClick={() => void act(window.dex.request('conv.delete', { convId: c.id }), `${c.name} is deleted: it is under Deleted groups`).then((done) => { setDeleting(false); if (done) onClose(); })}>Delete this {what}</button>
          </div>
        </Dialog>
      )}
    </Dialog>
  );
}
