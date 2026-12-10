// Guests (docs/SPACE-GUESTS.md): Invite a guest, to a Space or to a one-to-one with chosen people;
// the badge a guest carries everywhere; who is a guest here and which invites are open; and the
// welcome a guest sees first.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { Conversation, GuestKind, GuestRoster, Ops, PublicUser, Session } from '@dex/core';
import { SPACE_GUEST_DAYS, SPACE_GUEST_DEFAULT_DAYS, GUEST_NAME_LIMIT, clientInvitation } from '@dex/core/spaceguests';
import { Avatar, Dialog, Icon, Segmented, confirmAction, useToast } from '../ui.tsx';
import { usePolicy } from '../policy.ts';
import logo from '../app-icon.svg';

// What the hub says I may do about guests (guests.can): invite one to a one-to-one; invite one to any group I am in
// because I hold "May invite guests" (management, a lead, a project engineer, the head of a department). The hub
// decides and checks again on every invite; this only keeps entries from showing to people it would refuse.
let rights = { direct: false, anySpace: false };
const rightsSubs = new Set<() => void>();
let rightsStarted = false;
const loadRights = () => void window.dex.request('guests.can').then((r) => { rights = r; for (const f of rightsSubs) f(); }).catch(() => { /* an older hub: the group's owner and admins only */ });
/** Keeps the component up to date with what I may do about guests. */
export function useInviteRights(): { direct: boolean; anySpace: boolean } {
  useEffect(() => {
    if (!rightsStarted) {
      rightsStarted = true;
      // a tick in People & roles, a role, the office's switch, or becoming owner or admin of a group changes it
      window.dex.onHubEvent((name) => { if (name === 'user.updated' || name === 'policy.updated' || name === 'conv.updated' || name === 'org.updated') loadRights(); });
    }
    loadRights();
  }, []);
  return useSyncExternalStore((f) => { rightsSubs.add(f); return () => rightsSubs.delete(f); }, () => rights);
}

/** Who may invite a guest to this Space from the Space itself. */
export function canInviteGuest(c: Conversation, me: PublicUser | undefined, policyOn: boolean): boolean {
  if (!me || c.kind !== 'space' || c.everyone || c.archived || me.role === 'guest' || me.role === 'bot') return false;
  if (me.role === 'owner' || me.role === 'admin') return true;
  return policyOn && (c.createdBy === me.id || c.moderators.includes(me.id) || rights.anySpace);
}

/**
 * Who is shown Invite a guest in a Space: its owner and admins, people who hold "May invite guests", and
 * administrators. Nobody else sees the entry. When the office has switched invites off, the dialog says who can.
 * A component that uses it also calls useInviteRights(), to draw again when the hub has answered.
 */
export function offersGuestInvite(c: Conversation, me: PublicUser | undefined): boolean {
  return canInviteGuest(c, me, true);
}

/** GUEST or CLIENT beside the name of anyone from outside the office, wherever they are named. */
export function GuestBadge({ user }: { user: Pick<PublicUser, 'role' | 'guestKind' | 'company'> | undefined | null }) {
  if (!user || user.role !== 'guest') return null;
  return <span className={`guest-badge${user.guestKind === 'client' ? ' client' : ''}`} title={user.company ? `From outside the office · ${user.company}` : 'From outside the office'}>{user.guestKind === 'client' ? 'Client' : 'Guest'}</span>;
}

const shortDate = (t: number) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/**
 * Invite a guest. With `c`: to that Space. Without: to a one-to-one with people chosen from `staff`
 * (the guest gets a Direct conversation with each, and sees nobody else).
 */
export function InviteGuestDialog({ c, me, staff = [], onClose }: { c?: Conversation; me: PublicUser; staff?: PublicUser[]; onClose: () => void }) {
  const toast = useToast();
  const policy = usePolicy();
  const admin = me.role === 'owner' || me.role === 'admin';
  const allowed = admin || policy.spaceGuestInvites === true;
  const [name, setName] = useState('');
  const [company, setCompany] = useState('');
  const [email, setEmail] = useState('');
  const [kind, setKind] = useState<GuestKind>('client');
  const [days, setDays] = useState<number>(SPACE_GUEST_DEFAULT_DAYS);
  const [note, setNote] = useState('');
  const [withIds, setWithIds] = useState<string[]>([me.id]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<Ops['guests.inviteToSpace']['res'] | null>(null);
  const [office, setOffice] = useState('our office');
  useEffect(() => { void window.dex.getState().then((s) => { if (s.session?.hub.name) setOffice(s.session.hub.name); }).catch(() => {}); }, []);

  const people = [me, ...staff.filter((u) => u.id !== me.id && u.role !== 'guest' && u.role !== 'bot')];
  const emailOk = !email.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
  const create = () => {
    setBusy(true);
    const common = { name: name.trim(), company: company.trim() || undefined, email: email.trim() || undefined, kind, days, note: note.trim() || undefined };
    void (c ? window.dex.request('guests.inviteToSpace', { convId: c.id, ...common }) : window.dex.request('guests.inviteDirect', { userIds: withIds, ...common }))
      .then(setMade).catch((e: Error) => toast(e.message, true)).finally(() => setBusy(false));
  };
  const copy = (text: string, ok: string) => void navigator.clipboard.writeText(text).then(() => toast(ok)).catch(() => toast('Could not copy', true));
  const title = c ? `Invite a guest to ${c.name}` : 'Invite a guest to a one-to-one';

  if (!allowed) {
    return (
      <Dialog title={title} onClose={onClose} narrow>
        <p style={{ margin: 0 }}>Your office has turned off guest invites outside the Control room.</p>
        <p className="faint" style={{ margin: 0, fontSize: 12.5 }}>An administrator can invite the guest for you (Control room ▸ Guests), or switch invites back on for the owners and admins of groups, team leads, project engineers and management: Control room ▸ Policies ▸ Guests ▸ “Guests may be invited outside the Control room”.</p>
        <div className="dialog-actions"><button className="btn primary" onClick={onClose}>Close</button></div>
      </Dialog>
    );
  }

  if (made) {
    const guestName = made.guestName ?? name;
    const names = (made.directWith ?? []).map((id) => people.find((u) => u.id === id)?.displayName).filter((x): x is string => !!x);
    const text = clientInvitation({ guestName, inviter: me.displayName, office, space: c ? c.name ?? 'project' : null, people: names, code: made.code, codeExpiresAt: made.expiresAt, days: made.accessDays, outside: made.outside });
    const mail = `mailto:${encodeURIComponent(made.email ?? '')}?subject=${encodeURIComponent(`Your invitation to ${office} on Dexterity Connect`)}&body=${encodeURIComponent(text)}`;
    return (
      <Dialog title={`Invite for ${guestName}`} onClose={onClose}>
        <div className="dialog-cols guest-made">
        <div className="guest-code">
          <div className="label">Invite code · shown once</div>
          <div className="code big selectable">{made.code}</div>
          {made.outside?.link && (
            <>
              <div className="label">Browser link · nothing to install</div>
              <div className="code selectable guest-link">{made.outside.link}</div>
            </>
          )}
          <p className="faint" style={{ fontSize: 12.5, margin: 0 }}>For one {made.kind === 'client' ? 'client' : 'guest'}, {c ? `to ${c.name} only` : `to talk with ${names.join(', ') || 'you'} only`}. It can be used once, until {shortDate(made.expiresAt)}; their {made.accessDays} days start when they use it. You can withdraw it before then.</p>
          {made.outside && (
            <>
              <div className="label">Code for the app, from anywhere</div>
              <div className="code selectable guest-link">{made.outside.code}</div>
            </>
          )}
          {!made.outside && <p className="faint" style={{ fontSize: 12.5, margin: 0 }}>This code works on the office network, in the app (“Join as a guest or client” on the welcome screen). For a guest on their own network, an administrator turns on access from outside the office (Control room ▸ Outside the office).</p>}
          {made.outside && !made.outside.link && <p className="faint" style={{ fontSize: 12.5, margin: 0 }}>There is no browser link yet: the web app is served by your office’s meeting site, which is not set up (Control room ▸ Outside the office). The guest installs the app and pastes the long code.</p>}
        </div>
        <div>
        <div className="label">The invitation, ready to send</div>
        <pre className="guest-invitation selectable">{text}</pre>
        <p className="faint" style={{ fontSize: 12, margin: 0 }}>Dexterity Connect does not send email itself. “Write an email” opens your own mail app with this invitation written{made.email ? ` to ${made.email}` : ''}; or copy it into any message.</p>
        </div>
        </div>
        <div className="dialog-actions" style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button className="btn ghost" onClick={() => copy(made.code, 'Code copied')}><Icon name="copy" size={15} />Copy code</button>
          {made.outside?.link && <button className="btn ghost" onClick={() => copy(made.outside!.link!, 'Link copied')}><Icon name="globe" size={15} />Copy link</button>}
          <a className="btn ghost" href={mail}><Icon name="mail" size={15} />Write an email</a>
          <button className="btn primary" onClick={() => copy(text, 'Invitation copied')}><Icon name="copy" size={15} />Copy invitation</button>
        </div>
      </Dialog>
    );
  }
  const shown = people.filter((u) => !q || u.displayName.toLowerCase().includes(q.toLowerCase()));
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="dialog-cols guest-form">
      <div>
      <p className="faint" style={{ margin: 0, fontSize: 12.5 }}>{c
        ? 'A client or consultant joins this group only: they see its messages and its people, and nothing else in the office. You get a code and an invitation to send them yourself.'
        : 'A client or consultant gets a Direct conversation with each person you choose, and sees nobody else in the office. You get a code and an invitation to send them yourself.'}</p>
      {!c && (
        <>
          <label className="label" htmlFor="guest-with">They will talk to</label>
          {people.length > 8 && <input id="guest-with" className="input" placeholder="Search people" value={q} onChange={(e) => setQ(e.target.value)} />}
          <div className="guest-with" role="group" aria-label="They will talk to">
            {shown.map((u) => (
              <label key={u.id} className="check-line">
                <input type="checkbox" checked={withIds.includes(u.id)} disabled={u.id === me.id && !admin}
                  onChange={(e) => setWithIds(e.target.checked ? [...withIds, u.id] : withIds.filter((x) => x !== u.id))} />
                <span translate="no">{u.id === me.id ? `${u.displayName} (you)` : u.displayName}</span>
              </label>
            ))}
          </div>
        </>
      )}
      <label className="label" htmlFor="guest-name">Their name</label>
      <input id="guest-name" className="input" autoFocus maxLength={GUEST_NAME_LIMIT} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Ana Pereira" />
      <label className="label" htmlFor="guest-company">Company</label>
      <input id="guest-company" className="input" maxLength={GUEST_NAME_LIMIT} value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Optional" />
      </div>
      <div>
      <Segmented<GuestKind> label="Badge" value={kind} onChange={setKind} options={[{ value: 'client', label: 'Client' }, { value: 'guest', label: 'Guest (consultant, vendor)' }]} />
      <label className="label" htmlFor="guest-email">Email</label>
      <input id="guest-email" className="input" type="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Optional: to address the invitation in your mail app" aria-invalid={!emailOk} />
      <Segmented<number> label="Access for" value={days} onChange={setDays} options={SPACE_GUEST_DAYS.map((d) => ({ value: d, label: `${d} days` }))} />
      <label className="label" htmlFor="guest-note">Note for administrators</label>
      <input id="guest-note" className="input" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional, e.g. piping lead for the client" />
      {!c && <GuestRosterList scope={{ direct: true }} load={() => window.dex.request('guests.mine')} users={new Map([...staff, me].map((u) => [u.id, u] as const))} meId={me.id} heading="Your one-to-one guests" />}
      </div>
      </div>
      <div className="dialog-actions" style={{ justifyContent: 'flex-end' }}>
        <button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !name.trim() || !emailOk || (!c && !withIds.length)} onClick={create}><Icon name="plus" size={15} />Create invite</button>
      </div>
    </Dialog>
  );
}

/**
 * Open invites and the guests who are in: withdraw an invite, end a guest's access. `rev` reloads it.
 * `scope`: which access End access ends: the guest's access to this group, or to the one-to-ones I invited them to.
 */
export function GuestRosterList({ load, users, meId, heading, rev = 0, empty, scope }: { load: () => Promise<GuestRoster>; users: Map<string, PublicUser>; meId: string; heading: string; rev?: unknown; empty?: string; scope: { convId: string } | { direct: true } }) {
  const toast = useToast();
  const [r, setR] = useState<GuestRoster | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reload = useCallback(() => { void load().then(setR).catch(() => setR(null)); }, [rev]);
  useEffect(reload, [reload]);
  if (!r || (!r.invites.length && !r.guests.length)) return empty ? <p className="faint" style={{ margin: 0, fontSize: 12.5 }}>{empty}</p> : null;
  const who = (id: string | null) => (id ? users.get(id)?.displayName ?? 'a colleague' : 'an administrator');
  return (
    <div className="guest-roster">
      <div className="label">{heading}</div>
      {r.guests.map((g) => {
        const u = users.get(g.userId);
        return (
          <div key={g.userId} className="member-row">
            {u && <Avatar user={u} size="sm" />}
            <span className="sb-main">
              <span className="sb-name"><span translate="no">{u?.displayName ?? 'A guest'}</span> <GuestBadge user={u ?? { role: 'guest' }} /></span>
              <span className="sb-preview">{[u?.company, g.until ? `Access until ${shortDate(g.until)}` : 'Access ended', `invited by ${who(g.invitedBy)}`].filter(Boolean).join(' · ')}</span>
            </span>
            {g.canEnd && g.until !== null && <button className="btn ghost sm danger" onClick={() => void confirmAction({ title: `End ${u?.displayName ?? 'this guest'}’s access now?`, body: 'convId' in scope ? 'They leave this group now, and what they wrote stays. Access they hold to other groups or one-to-ones is not touched; if this is all they have, they are signed out on every device.' : 'Your one-to-one with them ends now, and what was written stays. Access they hold to groups is not touched; if this is all they have, they are signed out on every device.', confirm: 'End access', danger: true }).then((ok) => { if (ok) void window.dex.request('guests.end', { userId: g.userId, ...scope }).then(() => { toast('Access ended'); reload(); }).catch((e: Error) => toast(e.message, true)); })}>End access</button>}
          </div>
        );
      })}
      {r.invites.map((i) => (
        <div key={i.id} className="member-row">
          <span className="avatar sm invite-tile" aria-hidden="true"><Icon name="mail" size={14} /></span>
          <span className="sb-main">
            <span className="sb-name"><span translate="no">{i.guestName ?? 'A guest'}</span> <span className="guest-badge pending">Invited</span></span>
            <span className="sb-preview">{[i.company, `code …${i.hint}`, `usable until ${shortDate(i.expiresAt)}`, `by ${who(i.createdBy)}`].filter(Boolean).join(' · ')}</span>
          </span>
          {(r.canInvite || i.createdBy === meId) && <button className="btn ghost sm" onClick={() => void window.dex.request('guests.revokeInvite', { id: i.id }).then(() => { toast('Invite withdrawn'); reload(); }).catch((e: Error) => toast(e.message, true))}>Withdraw</button>}
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ the guest's first screen
const SEEN = (hub: string, me: string) => `dex.guestWelcome.${hub}.${me}`;

/** Shown once to a guest on each office: where they are, who is here, what they can do. */
export function GuestWelcome({ session, spaces }: { session: Session; spaces: Conversation[] }) {
  const key = SEEN(session.hub.id, session.me.id);
  const [open, setOpen] = useState(() => session.me.role === 'guest' && !localStorage.getItem(key));
  const users = new Map(session.users.map((u) => [u.id, u] as const));
  // a one-to-one guest has no Space: the people they were invited to talk to
  const contacts = spaces.length ? [] : session.users.filter((u) => u.id !== session.me.id && u.role !== 'bot');
  if (!open || (!spaces.length && !contacts.length)) return null;
  const close = () => { localStorage.setItem(key, String(Date.now())); setOpen(false); };
  const role = (c: Conversation, u: PublicUser) => (u.id === session.me.id ? 'You, guest' : u.role === 'guest' ? 'Guest' : c.createdBy === u.id ? `Owner${u.title ? ` · ${u.title}` : ''}` : c.moderators.includes(u.id) ? `Admin${u.title ? ` · ${u.title}` : ''}` : u.title ?? '');
  return (
    <Dialog title={`Welcome to ${session.hub.name}`} onClose={close}>
      <div className="guest-welcome">
        <img src={logo} alt="" width={44} height={44} />
        <p style={{ margin: 0 }}>You are a guest of <b>{session.hub.name}</b> on Dexterity Connect.</p>
      </div>
      {spaces.map((c) => (
        <section key={c.id} className="guest-space">
          <div className="label">Your Space · {c.name}</div>
          {c.topic && <p className="faint" style={{ margin: '0 0 6px' }}>{c.topic}</p>}
          {c.members.map((id) => users.get(id)).filter((u): u is PublicUser => !!u && u.role !== 'bot').map((u) => (
            <div key={u.id} className="member-row">
              <Avatar user={u} size="sm" />
              <span className="sb-main"><span className="sb-name" translate="no">{u.displayName}</span><span className="sb-preview">{role(c, u)}</span></span>
            </div>
          ))}
        </section>
      ))}
      {contacts.length > 0 && (
        <section className="guest-space">
          <div className="label">Who you can write to</div>
          {contacts.map((u) => (
            <div key={u.id} className="member-row">
              <Avatar user={u} size="sm" />
              <span className="sb-main"><span className="sb-name" translate="no">{u.displayName}</span><span className="sb-preview">{u.title ?? ''}</span></span>
            </div>
          ))}
        </section>
      )}
      <div className="label">What you can do here</div>
      {spaces.length > 0 ? (
        <ul className="guest-can">
          <li>Read and write messages in {spaces.length === 1 ? 'this Space' : 'these Spaces'}, and reply in side-tracks.</li>
          <li>Send a direct message to anyone in {spaces.length === 1 ? 'it' : 'them'}.</li>
          <li>Join calls and meetings you are invited to (someone here lets you in from the lobby).</li>
          <li>You see only {spaces.length === 1 ? 'this Space' : 'these Spaces'} and {spaces.length === 1 ? 'its' : 'their'} people, nothing else in the office. Guests cannot send files: share them through your usual channel, or ask someone here to post them.</li>
        </ul>
      ) : (
        <ul className="guest-can">
          <li>Write to the people above: each has a Direct conversation with you, under People.</li>
          <li>Join calls and meetings you are invited to (someone here lets you in from the lobby).</li>
          <li>You see only these people, nothing else in the office. Guests cannot send files: share them through your usual channel, or ask someone here to post them.</li>
        </ul>
      )}
      <div className="dialog-actions"><button className="btn primary" onClick={close}>Start</button></div>
    </Dialog>
  );
}
