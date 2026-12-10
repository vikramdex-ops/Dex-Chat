// Guests from a Space (docs/SPACE-GUESTS.md): People ▸ Invite a guest, for the Space's creator and
// moderators when the office allows it (and for administrators), and the welcome a guest sees first.
import { useEffect, useState } from 'react';
import type { Conversation, Ops, PublicUser, Session } from '@dex/core';
import { SPACE_GUEST_DAYS, SPACE_GUEST_DEFAULT_DAYS, GUEST_NAME_LIMIT, clientInvitation } from '@dex/core/spaceguests';
import { Avatar, Dialog, Icon, Segmented, useToast } from '../ui.tsx';
import logo from '../app-icon.svg';

/** Who may invite a guest to this Space from the Space itself. */
export function canInviteGuest(c: Conversation, me: PublicUser | undefined, policyOn: boolean): boolean {
  if (!me || c.kind !== 'space' || c.everyone || c.archived || me.role === 'guest' || me.role === 'bot') return false;
  if (me.role === 'owner' || me.role === 'admin') return true;
  return policyOn && (c.createdBy === me.id || c.moderators.includes(me.id));
}

export function InviteGuestDialog({ c, me, onClose }: { c: Conversation; me: PublicUser; onClose: () => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [company, setCompany] = useState('');
  const [days, setDays] = useState<number>(SPACE_GUEST_DEFAULT_DAYS);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<Ops['guests.inviteToSpace']['res'] | null>(null);
  const [office, setOffice] = useState('our office');
  useEffect(() => { void window.dex.getState().then((s) => { if (s.session?.hub.name) setOffice(s.session.hub.name); }).catch(() => {}); }, []);

  const create = () => {
    setBusy(true);
    void window.dex.request('guests.inviteToSpace', { convId: c.id, name: name.trim(), company: company.trim() || undefined, days, note: note.trim() || undefined })
      .then(setMade).catch((e: Error) => toast(e.message, true)).finally(() => setBusy(false));
  };
  const copy = (text: string, ok: string) => void navigator.clipboard.writeText(text).then(() => toast(ok)).catch(() => toast('Could not copy', true));

  if (made) {
    const outside = (made as { outside?: { code: string; link: string } | null }).outside ?? null;
    const text = clientInvitation({ guestName: made.guestName ?? name, inviter: me.displayName, office, space: c.name ?? 'project', code: made.code, codeExpiresAt: made.expiresAt, days: made.accessDays, outside });
    return (
      <Dialog title={`Invite for ${made.guestName ?? name}`} onClose={onClose} narrow>
        <div className="guest-code">
          <div className="label">Invite code · shown once</div>
          <div className="code big selectable">{made.code}</div>
          <p className="faint" style={{ fontSize: 12.5, margin: 0 }}>For one guest, to {c.name} only. It can be used until {new Date(made.expiresAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}; their {made.accessDays} days start when they use it. Administrators see it, and can withdraw it, in the Control room’s Guests list.</p>
        </div>
        <pre className="guest-invitation selectable">{text}</pre>
        <div className="dialog-actions">
          <button className="btn ghost" onClick={() => copy(made.code, 'Code copied')}><Icon name="copy" size={15} />Copy code</button>
          <button className="btn primary" onClick={() => copy(text, 'Invitation copied')}><Icon name="copy" size={15} />Copy invitation</button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title={`Invite a guest to ${c.name}`} onClose={onClose} narrow>
      <p className="faint" style={{ margin: 0, fontSize: 12.5 }}>A client or consultant joins this Space only: they see its messages and its people, and nothing else in the office. You get a code and an invitation to send them yourself.</p>
      <label className="label" htmlFor="guest-name">Guest’s name</label>
      <input id="guest-name" className="input" autoFocus maxLength={GUEST_NAME_LIMIT} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Ana Pereira" />
      <label className="label" htmlFor="guest-company">Company</label>
      <input id="guest-company" className="input" maxLength={GUEST_NAME_LIMIT} value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Optional" />
      <Segmented<number> label="Access for" value={days} onChange={setDays} options={SPACE_GUEST_DAYS.map((d) => ({ value: d, label: `${d} days` }))} />
      <label className="label" htmlFor="guest-note">Note for administrators</label>
      <input id="guest-note" className="input" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional, e.g. piping lead for the client" />
      <div className="dialog-actions">
        <button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !name.trim()} onClick={create}><Icon name="plus" size={15} />Create invite</button>
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------------ the guest's first screen
const SEEN = (hub: string, me: string) => `dex.guestWelcome.${hub}.${me}`;

/** Shown once to a guest on each office: where they are, who is here, what they can do. */
export function GuestWelcome({ session, spaces }: { session: Session; spaces: Conversation[] }) {
  const key = SEEN(session.hub.id, session.me.id);
  const [open, setOpen] = useState(() => session.me.role === 'guest' && !localStorage.getItem(key));
  if (!open || !spaces.length) return null;
  const users = new Map(session.users.map((u) => [u.id, u] as const));
  const close = () => { localStorage.setItem(key, String(Date.now())); setOpen(false); };
  const role = (c: Conversation, u: PublicUser) => (u.id === session.me.id ? 'You, guest' : u.role === 'guest' ? 'Guest' : c.createdBy === u.id ? `Started this Space${u.title ? ` · ${u.title}` : ''}` : c.moderators.includes(u.id) ? `Moderator${u.title ? ` · ${u.title}` : ''}` : u.title ?? '');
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
      <div className="label">What you can do here</div>
      <ul className="guest-can">
        <li>Read and write messages in {spaces.length === 1 ? 'this Space' : 'these Spaces'}, and reply in side-tracks.</li>
        <li>Send a direct message to anyone in {spaces.length === 1 ? 'it' : 'them'}.</li>
        <li>Join calls and meetings you are invited to (someone here lets you in from the lobby).</li>
        <li>You see only {spaces.length === 1 ? 'this Space' : 'these Spaces'} and {spaces.length === 1 ? 'its' : 'their'} people, nothing else in the office. Guests cannot send files: share them through your usual channel, or ask someone here to post them.</li>
      </ul>
      <div className="dialog-actions"><button className="btn primary" onClick={close}>Start</button></div>
    </Dialog>
  );
}
