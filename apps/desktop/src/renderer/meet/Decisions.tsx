// Decision DNA in the app: decisions heard in a meeting waiting to be recorded, recorded ones with
// their DEC numbers, a decision's own page (who proposed and approved it, the moment it was
// settled, its documents and action points, the decisions before and after it, and the meetings
// that discussed it again), and the office register to search them all.
import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ActionPoint, DecisionDraft, DecisionLinkKind, DecisionPage, DecisionPerson, DecisionRecord, DecisionStatus, FileInfo, ImplementationState, PublicUser } from '@dex/core';
import { Avatar, Icon, sayProblem, useToast } from '../ui.tsx';
import { openWords } from '../chat/files.tsx';
import { openRecap } from './threadcards.tsx';
import { ApStrip } from './actions.tsx';
import { formatTime } from '../time.ts';
import './decisions.css';

export function openDecision(idOrRef: string): void { window.dispatchEvent(new CustomEvent('dex-decision', { detail: idOrRef })); }
export function openRegister(q = ''): void { window.dispatchEvent(new CustomEvent('dex-decisions', { detail: q })); }
/** Office memory: everything the office has on a subject (OfficeGraph.tsx). */
export function openGraph(q = ''): void { window.dispatchEvent(new CustomEvent('dex-graph', { detail: q })); }
const GraphSheet = lazy(() => import('./OfficeGraph.tsx').then((m) => ({ default: m.GraphSheet })));

const day = (t: number) => new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
const STATUS: Record<DecisionStatus, string> = { approved: 'APPROVED', rejected: 'TURNED DOWN', deferred: 'NOT SETTLED', superseded: 'SUPERSEDED' };
const IMPL: Record<ImplementationState, string> = { pending: 'Pending', 'in-progress': 'In progress', done: 'Done', 'not-needed': 'Not needed' };
const LINK: Record<DecisionLinkKind, string> = { related: 'Same subject', supersedes: 'Replaces', 'superseded-by': 'Replaced by', conflicts: 'Conflicts with' };
const who = (p: DecisionPerson | null) => p?.name ?? '—';

/** One recorded decision, as a ruled strip. */
export function DecisionCard({ r, compact }: { r: DecisionRecord; compact?: boolean }) {
  return (
    <button className={`dna-card${compact ? ' compact' : ''} st-${r.status}`} onClick={() => openDecision(r.id)} aria-label={`${r.ref}: ${r.statement}`}>
      <span className="dna-ref mono">{r.ref}</span>
      <span className="dna-statement" translate="no">{r.statement}</span>
      <span className="dna-tags">
        <span className={`tag mono st-${r.status}`}>{STATUS[r.status]}</span>
        {r.status === 'approved' && <span className={`tag mono impl-${r.implementation}`}>{IMPL[r.implementation].toUpperCase()}</span>}
        {!compact && <span className="faint small" translate="no">{`${who(r.proposedBy)} → ${who(r.approvedBy)} · ${day(r.decidedAt)}`}</span>}
        {r.links.some((l) => l.kind === 'conflicts') && <span className="tag mono st-conflict">CONFLICT</span>}
      </span>
    </button>
  );
}

/** A decision heard in the meeting: record it (it gets its number) or dismiss it. */
export function DraftCard({ d, files, actions, people }: { d: DecisionDraft; files: Array<{ file: FileInfo }>; actions: ActionPoint[]; people: string[] }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const dismiss = () => { setBusy(true); void window.dex.request('dec.dismiss', { draftId: d.id }).catch((e: Error) => { toast(e.message, true); setBusy(false); }); };
  return (
    <div className="dna-draft" role="group" aria-label={`Decision heard: ${d.statement}`}>
      <div className="dna-draft-head">
        <span className="cap mono">{d.source === 'ai' ? 'DECISION · OFFICE MODEL' : 'DECISION · HEARD'} · {formatTime(d.at)}</span>
        <span className={`tag mono st-${d.status}`}>{STATUS[d.status]}</span>
      </div>
      <p className="dna-statement" translate="no">{d.statement}</p>
      <p className="faint small" translate="no">{`Proposed by ${who(d.proposedBy)} · ${d.status === 'rejected' ? 'turned down' : 'approved'} by ${who(d.approvedBy)}`}</p>
      {d.evidence.length > 0 && (
        <details className="dna-evidence"><summary className="small">What was said</summary>
          <ol>{d.evidence.map((e, i) => <li key={i}><span className="mono faint">{formatTime(e.at)}</span> <b translate="no">{e.speaker}</b> <span translate="no">{e.text}</span></li>)}</ol>
        </details>
      )}
      {d.related.length > 0 && <p className="small dna-related"><Icon name="branch" size={12} />{d.related.map((x) => `${LINK[x.kind]} ${x.ref}`).join(' · ')}</p>}
      <div className="heard-actions">
        <button className="btn primary sm" disabled={busy} onClick={() => setOpen(true)}><Icon name="stamp" size={13} />Record</button>
        <button className="btn ghost sm" disabled={busy} onClick={dismiss}>Dismiss</button>
      </div>
      {open && <RecordDialog d={d} files={files} actions={actions} people={people} onClose={() => setOpen(false)} />}
    </div>
  );
}

function RecordDialog({ d, files, actions, people, onClose }: { d: DecisionDraft; files: Array<{ file: FileInfo }>; actions: ActionPoint[]; people: string[]; onClose: () => void }) {
  const toast = useToast();
  const [statement, setStatement] = useState(d.statement);
  const [status, setStatus] = useState<DecisionStatus>(d.status);
  const [proposed, setProposed] = useState(d.proposedBy?.name ?? '');
  const [approved, setApproved] = useState(d.approvedBy?.name ?? '');
  // action points and files whose words meet the decision's are ticked to start with
  const words = useMemo(() => new Set(statement.toLowerCase().split(/\W+/).filter((w) => w.length > 3)), [statement]);
  const overlaps = (t: string) => t.toLowerCase().split(/\W+/).some((w) => w.length > 3 && words.has(w));
  const [aps, setAps] = useState<Set<string>>(() => new Set(actions.filter((a) => overlaps(a.text)).map((a) => a.id)));
  const [docs, setDocs] = useState<Set<string>>(() => new Set(files.filter((f) => overlaps(f.file.name)).map((f) => f.file.id)));
  const [links, setLinks] = useState<Map<string, DecisionLinkKind>>(() => new Map(d.related.map((r) => [r.id, r.kind])));
  const [busy, setBusy] = useState(false);
  const person = (name: string, was: DecisionPerson | null): DecisionPerson | null => (name.trim() ? (was && was.name === name.trim() ? was : { id: null, name: name.trim() }) : null);
  const go = async () => {
    setBusy(true);
    try {
      const r = await window.dex.request('dec.record', {
        draftId: d.id, statement, status, proposedBy: person(proposed, d.proposedBy), approvedBy: person(approved, d.approvedBy),
        actionIds: [...aps], documents: files.filter((f) => docs.has(f.file.id)).map((f) => ({ kind: 'file' as const, id: f.file.id, name: f.file.name })),
        links: [...links].map(([id, kind]) => ({ id, kind })),
      });
      toast(`${r.ref} recorded`);
      onClose();
    } catch (e) { toast((e as Error).message, true); setBusy(false); }
  };
  return createPortal(
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dialog dna-record" role="dialog" aria-modal="true" aria-label="Record the decision">
        <h2>Record the decision</h2>
        <p className="faint small">It gets its permanent number (DEC-{new Date(d.at).getFullYear()}-…) and joins the office's decision register.</p>
        <label className="field"><span className="label">What was decided</span><textarea className="input" rows={3} value={statement} maxLength={500} onChange={(e) => setStatement(e.target.value)} /></label>
        <div className="dna-row">
          <label className="field"><span className="label">Outcome</span>
            <select className="input" value={status} onChange={(e) => setStatus(e.target.value as DecisionStatus)}><option value="approved">Approved</option><option value="rejected">Turned down</option><option value="deferred">Not settled</option></select>
          </label>
          <label className="field"><span className="label">Proposed by</span><input className="input" list="dna-people" value={proposed} onChange={(e) => setProposed(e.target.value)} /></label>
          <label className="field"><span className="label">{status === 'rejected' ? 'Turned down by' : 'Approved by'}</span><input className="input" list="dna-people" value={approved} onChange={(e) => setApproved(e.target.value)} /></label>
          <datalist id="dna-people">{people.map((p) => <option key={p} value={p} />)}</datalist>
        </div>
        {actions.length > 0 && (
          <fieldset className="dna-pick"><legend className="label">Action points that carry it out</legend>
            {actions.map((a) => <label key={a.id} className="check"><input type="checkbox" checked={aps.has(a.id)} onChange={(e) => setAps((s) => { const n = new Set(s); if (e.target.checked) n.add(a.id); else n.delete(a.id); return n; })} /><span className="mono">AP-{String(a.n).padStart(2, '0')}</span> <span translate="no">{a.text}</span></label>)}
          </fieldset>
        )}
        {files.length > 0 && (
          <fieldset className="dna-pick"><legend className="label">Documents</legend>
            {files.map((f) => <label key={f.file.id} className="check"><input type="checkbox" checked={docs.has(f.file.id)} onChange={(e) => setDocs((s) => { const n = new Set(s); if (e.target.checked) n.add(f.file.id); else n.delete(f.file.id); return n; })} /><Icon name="paperclip" size={12} /> <span translate="no">{f.file.name}</span></label>)}
          </fieldset>
        )}
        {d.related.length > 0 && (
          <fieldset className="dna-pick"><legend className="label">Earlier decisions on this subject</legend>
            {d.related.map((r) => (
              <label key={r.id} className="dna-link-row">
                <span className="mono">{r.ref}</span><span translate="no">{r.statement}</span>
                <select className="input sm" value={links.get(r.id) ?? ''} onChange={(e) => setLinks((m) => { const n = new Map(m); if (e.target.value) n.set(r.id, e.target.value as DecisionLinkKind); else n.delete(r.id); return n; })}>
                  <option value="">Not linked</option><option value="related">Same subject</option><option value="supersedes">This replaces it</option><option value="conflicts">Conflicts with it</option>
                </select>
              </label>
            ))}
          </fieldset>
        )}
        <div className="row-actions"><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || statement.trim().length < 4} onClick={() => void go()}><Icon name="stamp" size={14} />Record it</button></div>
      </div>
    </div>,
    document.body,
  );
}

/** The decision page and the register, opened from anywhere (openDecision / openRegister). */
export function DecisionHost({ users, meId, jump }: { users: Map<string, PublicUser>; meId: string; jump: (convId: string, messageId?: string) => void }) {
  const [page, setPage] = useState<string | null>(null);
  const [register, setRegister] = useState<string | null>(null);
  const [graph, setGraph] = useState<string | null>(null);
  useEffect(() => {
    const a = (e: Event) => setPage(String((e as CustomEvent).detail));
    const b = (e: Event) => setRegister(String((e as CustomEvent).detail ?? ''));
    const g = (e: Event) => setGraph(String((e as CustomEvent).detail ?? ''));
    window.addEventListener('dex-decision', a);
    window.addEventListener('dex-decisions', b);
    window.addEventListener('dex-graph', g);
    return () => { window.removeEventListener('dex-decision', a); window.removeEventListener('dex-decisions', b); window.removeEventListener('dex-graph', g); };
  }, []);
  return (
    <Suspense fallback={null}>
      {graph !== null && <GraphSheet q0={graph} onClose={() => setGraph(null)} jump={(c, m) => { setGraph(null); jump(c, m); }} />}
      {register !== null && <RegisterSheet q0={register} onClose={() => setRegister(null)} />}
      {page && <DecisionSheet id={page} users={users} meId={meId} onClose={() => setPage(null)} />}
    </Suspense>
  );
}

function useEsc(onClose: () => void): void {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.scrim')) { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
}

function DecisionSheet({ id, users, meId, onClose }: { id: string; users: Map<string, PublicUser>; meId: string; onClose: () => void }) {
  const toast = useToast();
  const [p, setP] = useState<DecisionPage | null>(null);
  const [aps, setAps] = useState<ActionPoint[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  useEsc(onClose);
  const load = () => void window.dex.request('dec.get', { id }).then((x) => {
    setP(x);
    if (x.record.occurrenceId && x.record.actionIds.length) void window.dex.request('ap.list', { occurrenceId: x.record.occurrenceId }).then((l) => setAps(l.actions.filter((a) => x.record.actionIds.includes(a.id)))).catch(() => {});
  }).catch((e: Error) => setProblem(e.message));
  useEffect(load, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => window.dex.onHubEvent((name, data) => { if ((name === 'dec.updated' && (data as DecisionRecord).id === p?.record.id) || name === 'ap.updated') load(); }), [p?.record.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const r = p?.record;
  const set = (patch: Record<string, unknown>) => { if (r) void window.dex.request('dec.update', { id: r.id, ...patch }).then(load).catch((e: Error) => toast(e.message, true)); };
  // the subject's history: this decision, those linked to it, and the meetings that took it up again
  const timeline = useMemo(() => {
    if (!p) return [];
    return [
      ...[p.record, ...p.linked].map((x) => ({ at: x.decidedAt, kind: 'decision' as const, x })),
      ...p.discussed.map((m) => ({ at: m.at, kind: 'meeting' as const, m })),
    ].sort((a, b) => a.at - b.at);
  }, [p]);
  return createPortal(
    <div className="recap-scrim dna-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="recap-sheet dna-sheet" role="dialog" aria-modal="true" aria-label={r ? `${r.ref}: ${r.statement}` : 'Decision'}>
        {!p && !problem && <div className="tl-more"><span className="spinner" /></div>}
        {problem && <div className="recap-empty"><p>{problem}</p><button className="btn" onClick={onClose}>Close</button></div>}
        {r && p && (
          <>
            <header className="recap-tb">
              <div className="tb-cell tb-title"><span className="cap mono">DECISION · {r.ref}</span><h2 translate="no">{r.statement}</h2></div>
              <div className="tb-cell"><span className="cap mono">OUTCOME</span><span className={`tag mono st-${r.status}`}>{STATUS[r.status]}</span></div>
              <div className="tb-cell"><span className="cap mono">IMPLEMENTATION</span><span>{IMPL[r.implementation]}</span></div>
              <div className="tb-cell"><span className="cap mono">PROPOSED BY</span><span translate="no">{who(r.proposedBy)}</span></div>
              <div className="tb-cell"><span className="cap mono">APPROVED BY</span><span translate="no">{who(r.approvedBy)}</span></div>
              <div className="tb-cell"><span className="cap mono">DECIDED</span><span>{day(r.decidedAt)} · {formatTime(r.decidedAt)}</span></div>
              <div className="tb-actions">
                {r.occurrenceId && <button className="btn sm" onClick={() => { onClose(); openRecap(r.occurrenceId!); }}><Icon name="recap" size={14} />The meeting</button>}
                <button className="btn sm" onClick={() => { onClose(); openGraph(r.statement); }}><Icon name="branch" size={14} />Everything on this subject</button>
                <button className="btn sm" onClick={() => void navigator.clipboard.writeText(`${r.ref}: ${r.statement}`).then(() => toast('Copied'))}><Icon name="copy" size={14} />Copy</button>
                <button className="icon-btn" onClick={onClose} aria-label="Close" title="Close (Esc)"><Icon name="x" size={16} /></button>
              </div>
            </header>
            <div className="recap-body">
              {p.mayEdit && (
                <div className="dna-edit">
                  <label className="field"><span className="label">Outcome</span>
                    <select className="input sm" value={r.status} onChange={(e) => set({ status: e.target.value })}>{(Object.keys(STATUS) as DecisionStatus[]).map((s) => <option key={s} value={s}>{STATUS[s].toLowerCase()}</option>)}</select>
                  </label>
                  {r.status === 'approved' && (
                    <label className="field"><span className="label">Implementation</span>
                      <select className="input sm" value={r.implementation} disabled={aps.some((a) => a.status !== 'dropped')} title={aps.some((a) => a.status !== 'dropped') ? 'Follows its action points: it is done when they are' : undefined} onChange={(e) => set({ implementation: e.target.value })}>{(Object.keys(IMPL) as ImplementationState[]).map((s) => <option key={s} value={s}>{IMPL[s]}</option>)}</select>
                    </label>
                  )}
                </div>
              )}
              <section className="recap-sec"><h3 className="recap-label"><span className="mono">01</span>WHAT WAS SAID</h3>
                {!r.evidence.length && <p className="faint">Recorded by hand: no lines are attached.</p>}
                <ol className="recap-lines">{r.evidence.map((e, i) => <li key={i}><span className="mono faint">{formatTime(e.at)}</span><span className="rl-who" translate="no">{e.speaker}</span><span /><span /><span className="rl-text selectable" translate="no">{e.text}</span><span /></li>)}</ol>
                <p className="faint small">{`${r.meetingTitle} · ${day(r.decidedAt)} · ${r.source === 'ai' ? 'drafted by the office model, recorded by a person' : r.source === 'speech' ? 'heard in the meeting, recorded by a person' : 'recorded by hand'}`}</p>
              </section>
              <section className="recap-sec"><h3 className="recap-label"><span className="mono">02</span>ACTION POINTS<span className="mono faint">{aps.length || ''}</span></h3>
                {!aps.length && <p className="faint">None linked.</p>}
                {aps.map((a) => <ApStrip key={a.id} ap={a} users={users} meId={meId} compact title={<span translate="no">{a.text}</span>} />)}
              </section>
              <section className="recap-sec"><h3 className="recap-label"><span className="mono">03</span>DOCUMENTS<span className="mono faint">{r.documents.length || ''}</span></h3>
                {!r.documents.length && <p className="faint">None linked.</p>}
                <ul className="recap-files">{r.documents.map((d, i) => (
                  <li key={i}><Icon name="paperclip" size={14} /><span className="rf-name" translate="no">{d.name}</span>
                    {d.kind === 'file' && d.id && window.dex.openFile && <button className="link sm" onClick={() => void window.dex.openFile!(d.id!, d.name).catch(sayProblem)}>{openWords(d.name).label}</button>}</li>
                ))}</ul>
              </section>
              <section className="recap-sec"><h3 className="recap-label"><span className="mono">04</span>THE SUBJECT OVER TIME</h3>
                {timeline.length <= 1 && <p className="faint">No other meeting has taken this subject up yet.</p>}
                {timeline.length > 1 && (
                  <ol className="dna-timeline">
                    {timeline.map((t, i) => t.kind === 'decision' ? (
                      <li key={i} className={t.x.id === r.id ? 'here' : ''}>
                        <span className="mono faint">{day(t.at)}</span>
                        <DecisionCard r={t.x} compact />
                        {t.x.id !== r.id && <span className="tag mono">{LINK[r.links.find((l) => l.id === t.x.id)?.kind ?? 'related'].toUpperCase()}</span>}
                      </li>
                    ) : (
                      <li key={i} className="meeting">
                        <span className="mono faint">{day(t.at)}</span>
                        <button className="link" onClick={() => { onClose(); openRecap(t.m.occurrenceId); }} translate="no">{t.m.title}</button>
                        <span className="faint small" translate="no">{t.m.text}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </div>
          </>
        )}
      </section>
    </div>,
    document.body,
  );
}

function RegisterSheet({ q0, onClose }: { q0: string; onClose: () => void }) {
  const [q, setQ] = useState(q0);
  const [status, setStatus] = useState<'' | DecisionStatus | 'open'>('');
  const [list, setList] = useState<DecisionRecord[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  useEsc(onClose);
  const [problem, setProblem] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // a decision recorded, changed or superseded anywhere while the register is open shows here too
  useEffect(() => window.dex.onHubEvent((name) => { if (name === 'dec.updated') setTick((n) => n + 1); }), []);
  useEffect(() => {
    const t = setTimeout(() => void window.dex.request('dec.list', { q, ...(status ? { status } : {}) }).then((r) => { setList(r.decisions); setNext(r.next); setProblem(null); }).catch((e: Error) => { setList([]); setProblem(e.message); }), 200);
    return () => clearTimeout(t);
  }, [q, status, tick]);
  const more = () => { if (next) void window.dex.request('dec.list', { q, ...(status ? { status } : {}), before: next }).then((r) => { setList((l) => [...(l ?? []), ...r.decisions]); setNext(r.next); }).catch((e: Error) => setProblem(e.message)); };
  return createPortal(
    <div className="recap-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="recap-sheet dna-register" role="dialog" aria-modal="true" aria-label="Decision register">
        <header className="recap-tb">
          <div className="tb-cell tb-title"><span className="cap mono">OFFICE REGISTER</span><h2>Decisions</h2></div>
          <div className="tb-actions"><button className="icon-btn" onClick={onClose} aria-label="Close" title="Close (Esc)"><Icon name="x" size={16} /></button></div>
        </header>
        <div className="recap-body">
          <div className="dna-filter">
            <input className="input" type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by words, DEC number, person, meeting or document" aria-label="Search decisions" />
            <div className="seg" role="group" aria-label="Show">
              {([['', 'All'], ['open', 'Being carried out'], ['approved', 'Approved'], ['rejected', 'Turned down'], ['superseded', 'Superseded']] as const).map(([v, l]) => <button key={v} type="button" aria-pressed={status === v} onClick={() => setStatus(v)}>{l}</button>)}
            </div>
          </div>
          {!list && <div className="tl-more"><span className="spinner" /></div>}
          {problem && <p className="faint" role="alert">{`The register could not be read: ${problem}`}</p>}
          {list && !list.length && !problem && <p className="faint">{q ? 'No decision matches.' : 'No decisions are recorded yet. They come from meetings\' recaps.'}</p>}
          <div className="dna-list">{list?.map((r) => <DecisionCard key={r.id} r={r} />)}</div>
          {next && <button className="btn sm" onClick={more}>Show more</button>}
        </div>
      </section>
    </div>,
    document.body,
  );
}

/** The recap's decisions: recorded ones and the drafts still waiting. */
export function useDecisions(occurrenceId: string, initial: { records?: DecisionRecord[]; drafts?: DecisionDraft[] }) {
  const [records, setRecords] = useState<DecisionRecord[]>(initial.records ?? []);
  const [drafts, setDrafts] = useState<DecisionDraft[]>(initial.drafts ?? []);
  useEffect(() => { setRecords(initial.records ?? []); setDrafts(initial.drafts ?? []); }, [initial.records, initial.drafts]);
  useEffect(() => window.dex.onHubEvent((name, data) => {
    if (name === 'dec.draft' && (data as DecisionDraft).occurrenceId === occurrenceId) setDrafts((l) => (l.some((x) => x.id === (data as DecisionDraft).id) ? l : [...l, data as DecisionDraft]));
    if (name === 'dec.draftAnswered') setDrafts((l) => l.filter((x) => x.id !== (data as DecisionDraft).id));
    if (name === 'dec.updated' && (data as DecisionRecord).occurrenceId === occurrenceId) setRecords((l) => [...l.filter((x) => x.id !== (data as DecisionRecord).id), data as DecisionRecord].sort((a, b) => a.decidedAt - b.decidedAt));
  }), [occurrenceId]);
  return { records, drafts };
}

export function PersonChip({ p }: { p: DecisionPerson | null }) {
  if (!p) return <span className="faint">—</span>;
  return <span className="rt-who"><Avatar user={{ id: p.id ?? p.name, displayName: p.name }} size="sm" /><span translate="no">{p.name}</span></span>;
}
