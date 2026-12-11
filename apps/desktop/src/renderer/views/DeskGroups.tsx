// Desk ▸ Groups (docs/GROUPS.md): requests to join a closed group I own or help run, and suggestions about groups I
// own (archive a quiet one; an administrator asking me to look at one). Nothing here is decided for me: a request
// waits until I let the person in or decline; a quiet group stays until I archive it.
import { useEffect, useState } from 'react';
import type { GroupSuggestion, JoinRequest, PublicUser } from '@dex/core';
import { Avatar, Icon, presenceFor, useToast } from '../ui.tsx';
import { refreshGroupDesk, useGroupDesk } from '../desk/groups.ts';
import { ageWords } from '../desk/waiting.ts';

type Jump = (convId: string, messageId?: string, parentId?: string | null) => void;

const minutesSince = (t: number) => Math.max(0, Math.round((Date.now() - t) / 60_000));

export function DeskGroups({ users, jump }: { users: Map<string, PublicUser>; jump: Jump }) {
  const { requests, suggestions } = useGroupDesk();
  useEffect(() => { void refreshGroupDesk(); }, []);
  return (
    <section className="desk-group">
      {requests.length === 0 && suggestions.length === 0 && (
        <div className="empty desk-empty">
          <Icon name="people" size={36} />
          <span>Requests to join a closed group you run, and groups gone quiet that you own, show here. Nothing yet.</span>
        </div>
      )}
      {requests.map((r) => <RequestRow key={r.id} r={r} users={users} jump={jump} />)}
      {suggestions.map((s) => <SuggestionRow key={s.id} s={s} users={users} jump={jump} />)}
    </section>
  );
}

function RequestRow({ r, users, jump }: { r: JoinRequest; users: Map<string, PublicUser>; jump: Jump }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const u = users.get(r.userId);
  const who = u?.displayName ?? 'Someone';
  const decide = (approve: boolean) => {
    setBusy(true);
    void window.dex.request('group.join.decide', { requestId: r.id, approve })
      .then(() => { toast(approve ? `${who} is in ${r.convName} now` : `Declined: ${who} hears it`); void refreshGroupDesk(); })
      .catch((e: Error) => toast(e.message, true)).finally(() => setBusy(false));
  };
  return (
    <div className="desk-row">
      {u ? <Avatar user={u} presence={presenceFor(u.id)} size="sm" /> : <span className="desk-row-icon"><Icon name="user" size={18} /></span>}
      <button className="desk-main desk-open" onClick={() => jump(r.convId)}>
        <div className="desk-quote-text">{who} asks to join <b translate="no">{r.convName}</b></div>
        <div className="desk-meta">
          <span className="desk-tag mono callout">ASKS TO JOIN</span>
          {r.note && <span className="faint">“{r.note}”</span>}
          <span className="faint">{ageWords(minutesSince(r.createdAt))}</span>
        </div>
      </button>
      <div className="desk-actions">
        <button className="btn primary sm" disabled={busy} onClick={() => decide(true)}>Let in</button>
        <button className="btn ghost sm" disabled={busy} onClick={() => decide(false)}>Decline</button>
      </div>
    </div>
  );
}

function SuggestionRow({ s, users, jump }: { s: GroupSuggestion; users: Map<string, PublicUser>; jump: Jump }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const by = s.by ? users.get(s.by)?.displayName ?? 'An administrator' : null;
  const answer = (archive: boolean) => {
    setBusy(true);
    void window.dex.request('group.suggestion.answer', { id: s.id, archive })
      .then(() => { toast(archive ? `${s.convName} archived: it is kept, and can be brought back` : s.kind === 'quiet' ? 'Kept: you will not be asked again for a while' : 'Done'); void refreshGroupDesk(); })
      .catch((e: Error) => toast(e.message, true)).finally(() => setBusy(false));
  };
  const quietDays = Math.max(1, Math.round((Date.now() - (s.since ?? s.createdAt)) / 86_400_000));
  return (
    <div className="desk-row">
      <span className="desk-row-icon"><Icon name={s.kind === 'quiet' ? 'archive' : 'notice'} size={18} /></span>
      <button className="desk-main desk-open" onClick={() => jump(s.convId)}>
        <div className="desk-quote-text">{s.kind === 'quiet' ? <>Archive <b translate="no">{s.convName}</b>?</> : <>{by} asks you to look at <b translate="no">{s.convName}</b></>}</div>
        <div className="desk-meta">
          <span className="desk-tag mono">{s.kind === 'quiet' ? 'QUIET' : 'FROM CONTROL ROOM'}</span>
          <span className="faint">{s.kind === 'quiet' ? `No message for ${quietDays} days` : s.note ? `“${s.note}”` : 'Archive it if it is finished, or keep it going'}</span>
        </div>
      </button>
      <div className="desk-actions">
        <button className="btn sm" disabled={busy} title="Archived groups are kept and can be brought back" onClick={() => answer(true)}>Archive</button>
        <button className="btn ghost sm" disabled={busy} onClick={() => answer(false)}>{s.kind === 'quiet' ? 'Keep it' : 'Done'}</button>
      </div>
    </div>
  );
}
