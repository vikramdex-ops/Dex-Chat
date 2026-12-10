// The follow-up meeting, as its organiser plans it from the recap: why one is needed (what is
// still open), when (everyone needed free, or the series' next meeting), who, and the agenda;
// all of it can be changed before "Create the follow-up". Guests get the invitation by email.
import { useEffect, useState } from 'react';
import type { CalEvent, FollowUp, PublicUser } from '@dex/core';
import { Icon, sayProblem, useToast } from '../ui.tsx';
import { EventInvite } from './GuestLink.tsx';
import { formatTime } from '../time.ts';

const local = (t: number) => { const d = new Date(t); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const dayLong = (t: number) => new Date(t).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
const KIND: Record<string, string> = { question: 'QUESTION', decision: 'DECISION', action: 'ACTION', agenda: 'AGENDA' };

export function FollowUpPanel({ occurrenceId, users, meId }: { occurrenceId: string; users: Map<string, PublicUser>; meId: string }) {
  const toast = useToast();
  const [f, setF] = useState<FollowUp | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [start, setStart] = useState('');
  const [minutes, setMinutes] = useState(30);
  const [who, setWho] = useState<Set<string>>(new Set());
  const [agenda, setAgenda] = useState<Array<{ text: string; minutes: number }>>([]);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<CalEvent | null>(null);
  const [office, setOffice] = useState('Dexterity Connect');
  useEffect(() => {
    void window.dex.getState().then((s) => setOffice(s.session?.hub.name ?? s.hub?.name ?? 'Dexterity Connect')).catch(() => {});
    void window.dex.request('meet.followup', { occurrenceId }).then((x) => {
      setF(x); setTitle(x.title); setStart(local(x.startAt)); setMinutes(Math.round((x.endAt - x.startAt) / 60_000));
      setWho(new Set(x.participants.map((p) => p.userId).filter((id): id is string => !!id))); setAgenda(x.agenda);
      if (x.eventId) void window.dex.request('cal.get', { eventId: x.eventId }).then(setMade).catch(() => {});
    }).catch((e: Error) => setProblem(e.message));
  }, [occurrenceId]);
  if (problem) return <p className="faint">{problem}</p>;
  if (!f) return <div className="tl-more"><span className="spinner" /></div>;
  if (!f.needed && !made) return <p className="faint">Nothing is left open: no follow-up is needed. Open action points, unanswered questions, decisions left open or agenda items not reached would suggest one.</p>;
  if (f.state === 'dismissed' && !made) return <p className="faint">You decided no follow-up is needed. <button className="link sm" onClick={() => setF({ ...f, state: undefined })}>Plan one anyway</button></p>;
  const guests = f.participants.filter((p) => p.guest);
  const create = async () => {
    setBusy(true);
    try {
      const startAt = new Date(start).getTime();
      const r = await window.dex.request('meet.followup.create', { occurrenceId, title, startAt, endAt: startAt + minutes * 60_000, attendees: [...who].filter((id) => id !== meId), agenda, mode: f.mode });
      if (r.eventId) setMade(await window.dex.request('cal.get', { eventId: r.eventId }));
      toast(f.mode === 'next' ? 'The agenda is on the next meeting' : 'Follow-up created: it is on everyone\'s Calendar');
      setF({ ...f, state: 'created', eventId: r.eventId });
    } catch (e) { toast((e as Error).message, true); }
    setBusy(false);
  };
  if (made || f.state === 'created') {
    return (
      <div className="fu-done">
        <p><Icon name="check" size={14} />{made ? ` ${made.title} · ${dayLong(made.startAt)} · ${formatTime(made.startAt)}–${formatTime(made.endAt)}` : ' The agenda is on the series\' next meeting.'}</p>
        {made && guests.length > 0 && (
          <>
            <p className="faint small">{`Guests to invite: ${guests.map((g) => g.name).join(', ')}. Send them the invitation:`}</p>
            <EventInvite ev={made} users={users} meId={meId} office={office} />
          </>
        )}
      </div>
    );
  }
  return (
    <div className="fu">
      <p className="fu-why"><b>A follow-up looks needed:</b> {f.reasons.join(' · ')}.</p>
      <ol className="fu-open">
        {f.unresolved.slice(0, 12).map((u, i) => <li key={i}><span className="tag mono">{KIND[u.kind]}</span>{u.ref && <span className="mono">{u.ref}</span>}<span translate="no">{u.text}</span>{u.by && <span className="faint small" translate="no">{u.by}</span>}</li>)}
      </ol>
      <div className="fu-form">
        <label className="field"><span className="label">Title</span><input className="input" value={title} maxLength={140} onChange={(e) => setTitle(e.target.value)} /></label>
        {f.mode === 'next' ? (
          <p className="faint small">{`The series meets again ${dayLong(f.startAt)} at ${formatTime(f.startAt)}: the agenda goes on that meeting.`}</p>
        ) : (
          <div className="fu-row">
            <label className="field"><span className="label">When</span><input className="input" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></label>
            <label className="field"><span className="label">Minutes</span><input className="input" type="number" min={15} max={240} step={15} value={minutes} onChange={(e) => setMinutes(Math.max(15, Number(e.target.value) || 30))} /></label>
            <span className={`faint small fu-free${f.allFree ? '' : ' warn'}`}>{f.allFree ? 'Everyone needed is free then.' : 'Someone is busy at every time found: this is the earliest.'}</span>
          </div>
        )}
        <fieldset className="dna-pick"><legend className="label">Who</legend>
          {f.participants.map((p) => (
            <label key={p.userId ?? p.name} className="check">
              {p.userId ? <input type="checkbox" checked={who.has(p.userId)} disabled={p.userId === meId} onChange={(e) => setWho((s) => { const n = new Set(s); if (e.target.checked) n.add(p.userId!); else n.delete(p.userId!); return n; })} /> : <Icon name="mail" size={13} />}
              <span translate="no">{p.userId === meId ? 'You' : p.name}</span>{p.guest && <span className="tag mono">GUEST</span>}<span className="faint small">{p.why.join(' · ')}</span>
            </label>
          ))}
          {guests.length > 0 && <p className="faint small">Guests are invited by email once it is created.</p>}
        </fieldset>
        <fieldset className="dna-pick"><legend className="label">Agenda</legend>
          {agenda.map((a, i) => (
            <div key={i} className="fu-agenda">
              <input className="input sm" value={a.text} maxLength={140} onChange={(e) => setAgenda((l) => l.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} aria-label={`Agenda item ${i + 1}`} />
              <input className="input sm" type="number" min={1} max={120} value={a.minutes} onChange={(e) => setAgenda((l) => l.map((x, j) => (j === i ? { ...x, minutes: Number(e.target.value) || 5 } : x)))} aria-label="Minutes" />
              <button className="icon-btn" aria-label="Remove" onClick={() => setAgenda((l) => l.filter((_, j) => j !== i))}><Icon name="x" size={13} /></button>
            </div>
          ))}
          <button className="link sm" onClick={() => setAgenda((l) => [...l, { text: '', minutes: 10 }])}>Add an item</button>
        </fieldset>
      </div>
      <div className="row-actions" style={{ justifyContent: 'flex-start' }}>
        <button className="btn primary" disabled={busy || !title.trim()} onClick={() => void create()}><Icon name="calendar" size={14} />{f.mode === 'next' ? 'Put it on the next meeting' : 'Create the follow-up'}</button>
        <button className="btn ghost" disabled={busy} onClick={() => void window.dex.request('meet.followup.dismiss', { occurrenceId }).then(() => setF({ ...f, state: 'dismissed' })).catch(sayProblem)}>Not needed</button>
      </div>
    </div>
  );
}
