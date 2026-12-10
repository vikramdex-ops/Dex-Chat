// Dexterity One in Nib (the bridge; docs/ONE-DAYLOG.md): the person's attendance, leave and permission requests,
// tasks and running timer, read from One by the hub each time. One owns all of it: nothing here edits a task, and
// a leave or permission asked here is made in One, under One's rules. When One cannot be read the box says so and
// shows nothing, rather than an older reading as if it were current.
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { NibOneAsk, NibOneDay, NibOneDayAnswer, NibOneOffice, NibOnePerson } from '@dex/core';
import { refreshNib } from './store.ts';
import { useToast } from '../ui.tsx';

const REFRESH_MS = 5 * 60_000;
let answer: NibOneDayAnswer | null = null;
let users = 0;
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();
let readAt = 0;
let wired = false;
let soon: ReturnType<typeof setTimeout> | null = null;
const set = (a: NibOneDayAnswer) => { answer = a; readAt = Date.now(); for (const l of listeners) l(); };
const away = (e: unknown): NibOneDayAnswer => ({ linked: true, day: null, error: (e as Error).message || 'Dexterity One could not be asked.' });
export const refreshOneDay = () => window.dex.request('nib.one.day').then(set).catch((e) => set(away(e)));
const onFocus = () => { void refreshOneDay(); };

/** The day in One, re-read every five minutes and when the window comes back, while something on screen shows it. */
export function useOneDay(): NibOneDayAnswer | null {
  useEffect(() => {
    if (users++ === 0) {
      void refreshOneDay();
      timer = setInterval(() => void refreshOneDay(), REFRESH_MS);
      window.addEventListener('focus', onFocus);
    } else if (Date.now() - readAt > 30_000) void refreshOneDay();   // a view opening (the tray) on an older read
    if (!wired) { wired = true; window.dex.onHubEvent((name) => { if (name === 'nib.one.changed' && users > 0 && !soon) soon = setTimeout(() => { soon = null; void refreshOneDay(); }, 300 + Math.random() * 4000); }); }   // the whole office hears it at once: not everyone asks One in the same second
    return () => {
      if (--users === 0) { if (timer) clearInterval(timer); timer = null; window.removeEventListener('focus', onFocus); }
    };
  }, []);
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => answer);
}

const hm = (iso: string | null) => (iso && iso.length >= 16 ? iso.slice(11, 16) : '');
export const minutesWords = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`);
// One's times are the office's wall clock: the hub (in the office) says what moment that is, so the minutes are right in any time zone
const sinceMin = (at: number) => Math.max(0, Math.round((Date.now() - at) / 60_000));
/** One line for the running timer; null when nothing runs. */
export const timerLine = (d: NibOneDay | null | undefined) => (d?.timer ? `${d.timer.name}${d.timer.job ? ` · ${d.timer.job}` : ''} · running since ${hm(d.timer.since)}${d.timer.sinceAt ? ` (${minutesWords(sinceMin(d.timer.sinceAt))})` : ''}` : null);

const ASK: Record<NibOneAsk['kind'], (a: NibOneAsk) => string> = {
  late: (a) => (a.kind === 'late' ? `You came in ${a.minutes} min late${a.at ? ` (${hm(a.at)})` : ''}. One wants a permission or a leave for it.` : ''),
  absent: () => 'One has no punch for you today. On leave? Apply now.',
  early: () => 'You left before your hours were up. One wants a permission for it.',
  missing_out: () => 'One has no out-punch for you. Explain it in Dexterity One, or ask HR to correct it.',
};

/** The box: `wrap` is the wrap-up's variant (tasks as the day's record, no attendance actions). */
export function OneDayBox({ wrap }: { wrap?: boolean }) {
  const a = useOneDay();
  const toast = useToast();
  const [form, setForm] = useState<'permission' | 'leave' | null>(null);
  const [reason, setReason] = useState('');
  const [mins, setMins] = useState('');
  const minsOk = /^\d{1,3}$/.test(mins) && Number(mins) >= 1 && Number(mins) <= (a?.day?.permMaxMin ?? 600);
  const [type, setType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  if (!a || !a.linked) return null;
  const d = a.day;
  if (!d) return <div className="nib-one-box"><span className="label">Dexterity One</span><p className="faint">{a.error ?? 'Dexterity One could not be asked.'} Nothing from One is shown until it answers.</p><button className="link" onClick={() => void refreshOneDay()}>Try again</button></div>;
  // what One answered is shown, and Nib's own state (a leave note One's answer made or took off) is read again
  const send = (p: Promise<NibOneDayAnswer>, ok: string) => { setBusy(true); void p.then((r) => { set(r); setForm(null); setReason(''); toast(ok); void refreshNib(); }).catch((e: Error) => { toast(e.message, true); void refreshOneDay(); }).finally(() => setBusy(false)); };
  const types = d.leaveTypes.length ? d.leaveTypes : ['Casual', 'Sick'];
  const openLeave = () => { setType(types[0]); setFrom(d.date); setTo(d.date); setForm('leave'); };
  const done = d.tasks.filter((t) => t.done);
  const total = d.tasks.reduce((n, t) => n + t.minutesToday, 0);
  const run = timerLine(d);
  const open = d.requests.filter((r) => r.to >= d.date);
  return (
    <div className="nib-one-box">
      <span className="label">{`Dexterity One · read at ${new Date(d.at).toTimeString().slice(0, 5)}`}</span>
      {!wrap && d.holiday && <p className="faint">{`Holiday in One today: ${d.holiday}.`}</p>}
      {!wrap && d.onLeave && <p className="faint">On approved leave today in One.</p>}
      {!wrap && d.firstIn && !d.ask && <p className="faint">{`In at ${hm(d.firstIn)}${d.lastOut && d.lastOut !== d.firstIn ? `, last out ${hm(d.lastOut)}` : ''}.`}</p>}
      {!wrap && d.ask && (
        <div className="nib-one-ask" role="status">
          <p>{ASK[d.ask.kind](d.ask)}</p>
          {d.ask.kind !== 'missing_out' && !form && (
            <div className="nib-callout-actions">
              {d.ask.kind !== 'absent' && <button className="btn primary sm" onClick={() => setForm('permission')}>Ask for a permission{d.permsLeft !== null ? ` (${d.permsLeft} left)` : ''}</button>}
              <button className={`btn sm${d.ask.kind === 'absent' ? ' primary' : ' ghost'}`} onClick={openLeave}>Apply for leave</button>
            </div>
          )}
        </div>
      )}
      {!wrap && !d.ask && !form && <button className="link" onClick={openLeave}>Apply for leave in Dexterity One</button>}
      {!wrap && form === 'permission' && d.ask && (d.ask.kind === 'late' || d.ask.kind === 'early') && (
        <div className="nib-one-form">
          <input className="input" autoFocus maxLength={300} placeholder="Reason" aria-label="Reason for the permission" value={reason} onChange={(e) => setReason(e.target.value)} />
          {d.ask.kind === 'early' && <input className="input nib-one-min" type="number" min={1} max={d.permMaxMin ?? 600} step={1} placeholder="Minutes early" aria-label="Minutes early" value={mins} onChange={(e) => setMins(e.target.value)} />}
          <button className="btn primary sm" disabled={busy || !reason.trim() || (d.ask.kind === 'early' && !minsOk)} onClick={() => send(window.dex.request('nib.one.permission', { kind: (d.ask as { kind: 'late' | 'early' }).kind, day: d.date, reason, ...(d.ask!.kind === 'early' ? { minutes: Number(mins) } : {}) }), 'Asked in Dexterity One')}>Send to One</button>
          <button className="btn ghost sm" onClick={() => setForm(null)}>Cancel</button>
        </div>
      )}
      {!wrap && form === 'leave' && (
        <div className="nib-one-form">
          <select className="input" aria-label="Kind of leave" value={type} onChange={(e) => setType(e.target.value)}>{types.map((t) => <option key={t}>{t}</option>)}</select>
          <input type="date" className="input" aria-label="From" value={from} onChange={(e) => { setFrom(e.target.value); if (e.target.value > to) setTo(e.target.value); }} />
          <input type="date" className="input" aria-label="To" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          <input className="input" maxLength={500} placeholder="Reason" aria-label="Reason for the leave" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="btn primary sm" disabled={busy || !from || !to} onClick={() => send(window.dex.request('nib.one.leave', { type, from, to, reason }), 'Applied in Dexterity One')}>Send to One</button>
          <button className="btn ghost sm" onClick={() => setForm(null)}>Cancel</button>
        </div>
      )}
      {!wrap && open.length > 0 && (
        <ul className="nib-one-list">
          {open.map((r) => (
            <li key={`${r.kind}${r.id}`}>
              <span>{r.what}</span><span className="faint">{` · ${r.from === r.to ? r.from : `${r.from} to ${r.to}`} · `}</span><span className="mono">{r.status.toUpperCase()}</span>
              {r.kind === 'leave' && (r.status === 'Pending' || r.status === 'Lead approved') && <button className="link nib-one-act" disabled={busy} onClick={() => send(window.dex.request('nib.one.cancel', { id: r.id }), 'Withdrawn in Dexterity One')}>Withdraw</button>}
            </li>
          ))}
        </ul>
      )}
      {!wrap && d.approvals.length > 0 && (
        <div className="nib-one-wait">
          <span className="label">{d.approvals.length === 1 ? 'Waiting for you in Dexterity One · 1' : `Waiting for you in Dexterity One · ${d.approvals.length}`}</span>
          <ul className="nib-one-list">
            {d.approvals.map((p) => (
              <li key={`${p.kind}${p.id}`}>
                <span translate="no">{p.who}</span><span className="faint">{` · ${p.title} · ${p.from === p.to ? p.from : `${p.from} to ${p.to}`}${p.days ? ` · ${p.days} day${p.days === 1 ? '' : 's'}` : ''}${p.status === 'Lead approved' ? ' · lead approved' : ''}`}</span>
                {p.reason && <span className="nib-one-reason" translate="no">{p.reason}</span>}
                {d.decide ? (
                  <span className="nib-one-acts">
                  <button className="btn primary sm" disabled={busy} onClick={() => send(window.dex.request('nib.one.decide', { kind: p.kind, id: p.id, action: 'approve' }), `Approved for ${p.who}`)}>Approve</button>
                  <button className="btn ghost sm" disabled={busy} onClick={() => send(window.dex.request('nib.one.decide', { kind: p.kind, id: p.id, action: 'reject' }), `Rejected for ${p.who}`)}>Reject</button>
                </span>
                ) : <span className="faint nib-one-reason">Decide it in Dexterity One. Approving from Connect is switched off there.</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {run && <p className="nib-one-run"><span className="nib-one-dot" aria-hidden="true" />{run}</p>}
      {d.tasks.length > 0 ? (
        <>
          <span className="faint">{wrap ? `Tasks you finished or booked time on in One today are on your sheet already (${done.length} done, ${minutesWords(total)} on the timer). Add only other work below. Still open in One:` : `${d.tasks.length - done.length} open, ${done.length} done today, ${minutesWords(total)} on the timer.`}</span>
          <ul className="nib-one-list">
            {d.tasks.filter((t) => !wrap || !(t.done || t.minutesToday > 0 || t.runningSince)).map((t) => (
              <li key={t.id}>
                <span translate="no">{t.name}</span>{t.job && <span className="mono faint" translate="no">{` · ${t.job}`}</span>}
                <span className="faint">{`${t.assignedBy ? ` · from ${t.assignedBy}` : ''}${t.due && !t.done ? ` · due ${t.due.slice(0, 10)}` : ''}${t.minutesToday ? ` · ${minutesWords(t.minutesToday)}` : ''} · `}</span>
                <span className="mono">{t.runningSince ? 'RUNNING' : t.status.toUpperCase()}</span>
              </li>
            ))}
          </ul>
        </>
      ) : <span className="faint">No tasks of yours in One today.</span>}
    </div>
  );
}

/** One's line for a person on the register or a lead's card. */
export const onePersonLine = (p: NibOnePerson) => [
  p.leave === 'day' ? 'on leave' : p.site ? 'on site' : p.firstIn ? `in ${hm(p.firstIn)}` : 'no punch',
  p.leave === 'half' ? 'half-day leave' : '',
  `${p.tasksDone} done, ${p.tasksOpen} open`, p.minutes ? minutesWords(p.minutes) : 'no time booked', p.running ? `running: ${p.running}` : '',
].filter(Boolean).join(' · ');
/** Above One's lines: when they were read, or why there are none. */
export const oneReadLine = (o: NibOneOffice) => (o.people ? `Dexterity One · read at ${new Date(o.at).toTimeString().slice(0, 5)}` : `Dexterity One: ${o.error} Nothing of One’s is shown.`);

/** Who One's attendance has in, on leave or on site today (states only), re-read when the view opens. */
export function useOneOffice() {
  const [got, setGot] = useState<Awaited<ReturnType<typeof ask>> | null>(null);
  useEffect(() => { let live = true; void ask().then((r) => { if (live) setGot(r); }).catch(() => {}); return () => { live = false; }; }, []);
  return got;
}
const ask = () => window.dex.request('nib.one.office');
