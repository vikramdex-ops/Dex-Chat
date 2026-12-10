// Desk ▸ Waiting on (docs/WAITING.md): what I wait on, and what was asked of me. Mine alone: no lead,
// manager or administrator sees either list.
import { useEffect, useState } from 'react';
import type { PublicUser, WaitingItem } from '@dex/core';
import { firstLine } from '@dex/core/waiting';
import { Avatar, Icon, Segmented, presenceFor, useToast } from '../ui.tsx';
import { ageWords, clearWaiting, notMine, nudge, refreshWaiting, useWaiting } from '../desk/waiting.ts';

type Jump = (convId: string, messageId?: string, parentId?: string | null) => void;

// the first line of an encrypted message comes from this app's own copy (the hub never has the text)
const lines = new Map<string, Promise<string>>();
function useFirstLine(item: WaitingItem): string | null {
  const [text, setText] = useState<string | null>(item.preview);
  useEffect(() => {
    if (item.preview !== null) { setText(item.preview); return; }
    let p = lines.get(item.messageId);
    if (!p) { p = window.dex.request('msg.get', { messageId: item.messageId }).then((m) => (m.e2e === 'locked' ? 'Encrypted message' : firstLine(m.body))).catch(() => 'Message'); lines.set(item.messageId, p); }
    let live = true;
    void p.then((t) => { if (live) setText(t); });
    return () => { live = false; };
  }, [item.messageId, item.preview]);
  return text;
}

export function DeskWaiting({ users, meId, jump }: { users: Map<string, PublicUser>; meId: string; jump: Jump }) {
  const { mine, asked } = useWaiting();
  const [side, setSide] = useState<'mine' | 'asked'>('mine');
  useEffect(() => { void refreshWaiting(); }, []);
  const list = side === 'mine' ? mine : asked;
  return (
    <section className="desk-group">
      <Segmented<'mine' | 'asked'> label="Show" value={side} onChange={setSide} options={[
        { value: 'mine', label: mine.length ? `I’m waiting on · ${mine.length}` : 'I’m waiting on' },
        { value: 'asked', label: asked.length ? `Asked of me · ${asked.length}` : 'Asked of me' },
      ]} />
      {list.length === 0 && (
        <div className="empty desk-empty">
          <Icon name="clock" size={36} />
          <span>{side === 'mine'
            ? 'Asked someone something? Open your message’s menu ▸ Waiting for an answer. It stays here until they reply. Only you see this list.'
            : 'Questions people marked as waiting on you show here, oldest first, until you reply. Only you see this list.'}</span>
        </div>
      )}
      {list.map((it) => <Row key={it.messageId} it={it} side={side} users={users} meId={meId} jump={jump} />)}
    </section>
  );
}

function Row({ it, side, users, meId, jump }: { it: WaitingItem; side: 'mine' | 'asked'; users: Map<string, PublicUser>; meId: string; jump: Jump }) {
  const toast = useToast();
  const text = useFirstLine(it);
  const [busy, setBusy] = useState(false);
  const act = (p: Promise<unknown>, ok: string) => { setBusy(true); void p.then(() => toast(ok)).catch((e: Error) => toast(e.message, true)).finally(() => setBusy(false)); };
  const name = (id: string) => (id === meId ? 'You' : users.get(id)?.displayName ?? 'Former member');
  const who = side === 'mine' ? it.asked[0]?.id : it.askerId;
  const u = who ? users.get(who) : undefined;
  const people = side === 'mine'
    ? (it.asked.length ? it.asked.map((p) => `${name(p.id)}${p.left ? ' (left the office)' : p.back ? ` (on leave, back ${new Date(`${p.back}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })})` : p.notMine ? ' (says it is not theirs)' : ''}`).join(', ') : 'Anyone in the conversation')
    : `From ${name(it.askerId)}`;
  return (
    <div className="desk-row">
      {u ? <Avatar user={u} presence={presenceFor(u.id)} size="sm" /> : <span className="desk-row-icon"><Icon name="clock" size={18} /></span>}
      <button className="desk-main desk-open" onClick={() => jump(it.convId, it.messageId, it.parentId)}>
        <div className="desk-quote-text">{text ?? '…'}</div>
        <div className="desk-meta">
          <span className="desk-tag mono callout">{side === 'mine' ? 'WAITING' : 'ASKED'}</span>
          <span className="faint">{people}</span>
          <span className="faint">{ageWords(it.ageMinutes)}</span>
          {side === 'mine' && it.nudgedToday && <span className="faint">nudged today</span>}
        </div>
      </button>
      <div className="desk-actions">
        {side === 'mine' ? (
          <>
            <button className="btn ghost sm" disabled={busy || !it.canNudge} title={it.canNudge ? 'Post a gentle nudge under the message' : it.nudgedToday ? 'Once a working day' : 'Nobody who can answer it is in today'} onClick={() => act(nudge(it), 'Nudged')}>Nudge</button>
            <button className="btn ghost sm" disabled={busy} onClick={() => act(clearWaiting(it.messageId), 'Taken off your list')}>Got it</button>
          </>
        ) : (
          <>
            <button className="btn sm" onClick={() => jump(it.convId, it.messageId, it.parentId)}>Reply</button>
            <button className="btn ghost sm" disabled={busy} title="Not yours to answer: it leaves your list and the asker sees that" onClick={() => act(notMine(it.messageId), 'Taken off your list')}>Not mine</button>
          </>
        )}
      </div>
    </div>
  );
}
