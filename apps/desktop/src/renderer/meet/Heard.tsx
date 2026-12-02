// Action points heard in a meeting (said aloud, written down on the PCs): cards to log or dismiss.
// On the stage they reach the host, co-hosts and note-taker as they are said; in the recap, anyone
// in the thread can log what is still waiting. Logging makes an ordinary action point (a line in
// the meeting chat and the register), owner and date as heard and changeable before it is logged.
import { useEffect, useMemo, useState } from 'react';
import { apRef } from '@dex/core';
import type { PublicUser, RoomInfo, SpokenSuggestion } from '@dex/core';
import { Icon, useToast } from '../ui.tsx';
import { useChat } from '../chat/store.ts';
import { DueInput, OwnerSelect, logAction, ownerPool, ownerText } from './actions.tsx';
import { formatTime } from '../time.ts';

/** The suggestions of an occurrence still waiting, kept current from the hub's events. */
export function useHeard(occurrenceId: string | null | undefined, initial?: SpokenSuggestion[]): SpokenSuggestion[] {
  const [list, setList] = useState<SpokenSuggestion[]>(initial ?? []);
  useEffect(() => {
    if (!occurrenceId) return;
    let live = true;
    if (!initial) void window.dex.request('meet.suggestions', { occurrenceId }).then((r) => { if (live) setList(r.suggestions); }).catch(() => {});
    const off = window.dex.onHubEvent((name, data) => {
      const s = data as SpokenSuggestion;
      if (s?.occurrenceId !== occurrenceId) return;
      if (name === 'meet.suggestion') setList((l) => (l.some((x) => x.id === s.id) ? l : [...l, s]));
      if (name === 'meet.suggestionAnswered') setList((l) => l.filter((x) => x.id !== s.id));
    });
    return () => { live = false; off(); };
  }, [occurrenceId]); // eslint-disable-line react-hooks/exhaustive-deps
  return list;
}

export function HeardCard({ s, convId, users, meId, room, compact }: { s: SpokenSuggestion; convId: string; users: Map<string, PublicUser>; meId: string; room?: RoomInfo | null; compact?: boolean }) {
  const toast = useToast();
  const conv = useChat((x) => x.conversations.get(convId));
  const pool = useMemo(() => ownerPool(conv, users, room ?? null), [conv, users, room]);
  const [task, setTask] = useState(s.task);
  const [owner, setOwner] = useState({ ownerId: s.ownerId, ownerName: s.ownerName });
  const [due, setDue] = useState<string | null>(s.due);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const answer = (state: 'logged' | 'dismissed', actionId?: string) => window.dex.request('meet.suggestion.answer', { id: s.id, state, actionId: actionId ?? null });
  const log = async () => {
    if (busy || !task.trim()) return;
    setBusy(true);
    try {
      const via = room && room.convId === convId ? { roomId: room.id, ownerLabel: owner.ownerId || owner.ownerName ? ownerText(owner, users, meId) : '' } : undefined;
      const a = await logAction(convId, { task, ...owner, due, source: 'speech' }, via);
      await answer('logged', a.id);
      toast(`${apRef(a.n)} logged · ${ownerText(a, users, meId)}`);
    } catch (e) { toast((e as Error).message, true); setBusy(false); }
  };
  const dismiss = () => { setBusy(true); void answer('dismissed').catch((e: Error) => { toast(e.message, true); setBusy(false); }); };
  return (
    <div className={`heard-card${compact ? ' compact' : ''}`} role="group" aria-label={`Heard: ${s.task}`}>
      <div className="heard-head">
        <span className="cap mono">HEARD · {formatTime(s.at)}</span>
        <span className="faint" translate="no">{s.speakerId === meId ? 'You' : s.speakerName}</span>
      </div>
      {editing ? (
        <div className="heard-edit">
          <input className="input sm" value={task} maxLength={300} onChange={(e) => setTask(e.target.value)} aria-label="What needs doing" autoFocus />
          <OwnerSelect value={owner} pool={pool} meId={meId} onChange={setOwner} />
          <DueInput value={due} onChange={setDue} />
        </div>
      ) : (
        <p className="heard-task" translate="no">
          <b>{task}</b>
          <span className="faint">{` · ${ownerText(owner, users, meId)}${due ? ` · due ${due}` : ''}`}</span>
        </p>
      )}
      {!compact && <q className="heard-quote faint small" translate="no">{s.quote}</q>}
      <div className="heard-actions">
        <button className="btn primary sm" disabled={busy || !task.trim()} onClick={() => void log()}><Icon name="action" size={13} />Log</button>
        <button className="btn ghost sm" disabled={busy} onClick={() => setEditing(!editing)}>{editing ? 'Done' : 'Change'}</button>
        <button className="btn ghost sm" disabled={busy} onClick={dismiss}>Dismiss</button>
      </div>
    </div>
  );
}

/** On the stage: what was heard just now, for whoever keeps the register (the host, co-hosts, the note-taker). */
export function LiveHeard({ room, users, meId }: { room: RoomInfo; users: Map<string, PublicUser>; meId: string }) {
  const list = useHeard(room.occurrenceId);
  const keeper = room.hostId === meId || (room.coHosts ?? []).includes(meId) || room.noteTakerId === meId;
  const [hidden, setHidden] = useState(false);
  if (!keeper || !list.length) return null;
  const shown = list.slice(-3);
  return (
    <aside className="heard-live" aria-label="Action points heard">
      <div className="heard-live-bar">
        <span className="cap mono">ACTION POINTS HEARD{list.length > shown.length ? ` · ${list.length}` : ''}</span>
        <button className="icon-btn" aria-label={hidden ? 'Show them' : 'Fold them away'} onClick={() => setHidden(!hidden)}><Icon name={hidden ? 'plus' : 'minus'} size={14} /></button>
      </div>
      {!hidden && shown.map((s) => <HeardCard key={s.id} s={s} convId={room.convId} users={users} meId={meId} room={room} compact />)}
    </aside>
  );
}
