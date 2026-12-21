// Office memory (the Office Intelligence Graph): ask about a subject and see everything the
// office has on it that you may read. A timeline down the left, the subject's graph on the
// right (meetings, decisions, action points, documents and people around the question, joined
// by how they connect), then each kind in full. Every item opens where it came from.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Dossier, GraphAnswer, GraphEvent, GraphSnippet } from '@dex/core';
import { Avatar, Icon, sayProblem, useToast } from '../ui.tsx';
import { openWords } from '../chat/files.tsx';
import { openRecap } from './threadcards.tsx';
import { DecisionCard, openDecision } from './Decisions.tsx';
import { formatTime } from '../time.ts';
import './graph.css';


const day = (t: number) => new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
const KIND_LABEL: Record<GraphEvent['kind'], string> = { meeting: 'MEETING', decision: 'DECISION', action: 'ACTION', done: 'DONE', message: 'MESSAGE', document: 'DOCUMENT' };

export function GraphSheet({ q0, onClose, jump }: { q0: string; onClose: () => void; jump: (convId: string, messageId?: string) => void }) {
  const toast = useToast();
  const [q, setQ] = useState(q0);
  const [d, setD] = useState<Dossier | null>(null);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<GraphAnswer | null>(null);
  const [answering, setAnswering] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const run = (text: string) => {
    if (!text.trim()) { setD(null); return; }
    setBusy(true); setAnswer(null);
    void window.dex.request('graph.ask', { q: text }).then(setD).catch((e: Error) => toast(e.message, true)).finally(() => setBusy(false));
  };
  useEffect(() => { if (q0) run(q0); input.current?.focus(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.scrim, .dna-sheet')) { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const ask = () => {
    setAnswering(true);
    void window.dex.request('graph.answer', { q: d?.q ?? q }).then(setAnswer).catch((e: Error) => toast(e.message, true)).finally(() => setAnswering(false));
  };
  const openSnippet = (s: GraphSnippet) => { if (s.occurrenceId) { onClose(); openRecap(s.occurrenceId); } else if (s.convId) { onClose(); jump(s.convId, s.id); } };
  const openEvent = (e: GraphEvent) => {
    if (e.kind === 'meeting' && e.occurrenceId) { onClose(); openRecap(e.occurrenceId); return; }
    if (e.kind === 'decision') { openDecision(e.id); return; }
    if (e.convId) { onClose(); jump(e.convId, e.kind === 'message' ? e.id : undefined); }
  };
  const total = d ? d.meetings.length + d.decisions.length + d.actions.length + d.documents.length + d.messages.length : 0;
  return createPortal(
    <div className="recap-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="recap-sheet og-sheet" role="dialog" aria-modal="true" aria-label="Office memory">
        <header className="og-head">
          <div><span className="cap mono">OFFICE MEMORY</span><h2>What does the office know about…</h2></div>
          <form className="og-search" onSubmit={(e) => { e.preventDefault(); run(q); }}>
            <Icon name="search" size={16} />
            <input ref={input} className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="FST isometric submission, line 2-CW-104, the client portal…" aria-label="Ask about a subject" />
            <button className="btn primary" disabled={busy || !q.trim()}>{busy ? <span className="spinner" style={{ width: 14, height: 14 }} /> : 'Search'}</button>
          </form>
          <button className="icon-btn" onClick={onClose} aria-label="Close" title="Close (Esc)"><Icon name="x" size={16} /></button>
        </header>
        <div className="recap-body og-body">
          {!d && !busy && <p className="faint og-hint">Meetings (what was said), threads, decisions, action points and documents are searched together, only where you may read them. Each result opens where it came from.</p>}
          {d && !total && <p className="faint">Nothing on that yet. Try the words people would say: a project code, a line number, a client's name.</p>}
          {d && total > 0 && (
            <>
              <div className="og-counts" aria-label="What was found">
                {([['meetings', d.meetings.length], ['decisions', d.decisions.length], ['action points', d.actions.length], ['documents', d.documents.length], ['messages', d.messages.length], ['people', d.people.length]] as const).map(([k, n]) => <span key={k} className="og-count"><b>{n}</b>{k}</span>)}
              </div>
              {d.latest && <div className="og-banner"><span className="cap mono">LATEST · {day(d.latest.at)}</span><span translate="no">{d.latest.text}</span></div>}
              {d.conflicts.length > 0 && (
                <div className="og-banner warn" role="alert"><span className="cap mono">CHECK · {d.conflicts.length === 1 ? 'A POSSIBLE CONFLICT' : `${d.conflicts.length} POSSIBLE CONFLICTS`}</span>
                  {d.conflicts.map((c, i) => <span key={i}><button className="link" onClick={() => openDecision(c.a.id)}>{c.a.ref}</button> and <button className="link" onClick={() => openDecision(c.b.id)}>{c.b.ref}</button>{c.why === 'linked' ? ' were marked as conflicting.' : ' are both standing on the same subject: is one replaced?'}</span>)}
                </div>
              )}
              {d.delays.length > 0 && <div className="og-banner amber"><span className="cap mono">SLIPPED</span>{d.delays.slice(0, 4).map((x) => <span key={x.id + x.text} translate="no">{x.text}</span>)}</div>}
              {d.canAnswer && !answer && <button className="btn" disabled={answering} onClick={ask}>{answering ? <><span className="spinner" style={{ width: 13, height: 13 }} /> The office model is writing…</> : <><Icon name="insight" size={14} />Write me an answer from these</>}</button>}
              {answer && (
                <div className="og-answer">
                  <span className="cap mono">ANSWER · OFFICE MODEL · {answer.model}</span>
                  <p translate="no">{answer.text}</p>
                  <ul>{answer.points.map((p, i) => <li key={i} translate="no">{p.text} {p.cites.map((n) => answer.sources[n - 1] && <button key={n} className="og-cite mono" title={answer.sources[n - 1].text} onClick={() => openSnippet(answer.sources[n - 1])}>{n}</button>)}</li>)}</ul>
                  {answer.dropped > 0 && <p className="faint small">{`${answer.dropped} point${answer.dropped === 1 ? ' was' : 's were'} left out: the sources did not support ${answer.dropped === 1 ? 'it' : 'them'}.`}</p>}
                </div>
              )}
              <div className="og-split">
                <Timeline events={d.timeline} open={openEvent} />
                <Graph d={d} onMeeting={(id) => { onClose(); openRecap(id); }} onDecision={openDecision} />
              </div>
              {d.unresolved.length > 0 && (
                <section className="recap-sec"><h3 className="recap-label"><span className="mono">01</span>STILL OPEN<span className="mono faint">{d.unresolved.length}</span></h3>
                  <ul className="og-list">{d.unresolved.map((u, i) => <li key={i}><span className="tag mono">{u.kind.toUpperCase()}</span>{u.ref && <span className="mono">{u.ref}</span>}<span translate="no">{u.text}</span>{u.occurrenceId && <button className="link sm" onClick={() => { onClose(); openRecap(u.occurrenceId!); }}>Its meeting</button>}</li>)}</ul>
                </section>
              )}
              {d.meetings.length > 0 && (
                <section className="recap-sec"><h3 className="recap-label"><span className="mono">02</span>MEETINGS<span className="mono faint">{d.meetings.length}</span></h3>
                  {d.meetings.map((m) => (
                    <div key={m.occurrenceId} className="og-meeting">
                      <button className="link" onClick={() => { onClose(); openRecap(m.occurrenceId); }}><b translate="no">{m.title}</b></button><span className="mono faint">{m.no} · {day(m.startedAt)}</span>
                      <ol className="recap-lines">{m.hits.map((h) => <li key={h.id}><span className="mono faint">{formatTime(h.at)}</span><span className="rl-who" translate="no">{h.who}</span><span /><span /><span className="rl-text" translate="no">{h.text}</span><span /></li>)}</ol>
                    </div>
                  ))}
                </section>
              )}
              {d.decisions.length > 0 && <section className="recap-sec"><h3 className="recap-label"><span className="mono">03</span>DECISIONS<span className="mono faint">{d.decisions.length}</span></h3><div className="dna-list">{d.decisions.map((r) => <DecisionCard key={r.id} r={r} />)}</div></section>}
              {d.actions.length > 0 && (
                <section className="recap-sec"><h3 className="recap-label"><span className="mono">04</span>ACTION POINTS<span className="mono faint">{d.actions.length}</span></h3>
                  <ul className="og-list">{d.actions.map((a) => <li key={a.id}><span className="mono">{a.ref}</span><span translate="no">{a.text}</span><span className="faint small" translate="no">{a.ownerName ?? 'No owner'}{a.due ? ` · due ${a.due}` : ''}</span><span className={`tag mono${a.overdue ? ' st-conflict' : a.status === 'done' ? ' st-approved' : ''}`}>{a.overdue ? 'LATE' : a.status.toUpperCase()}</span><button className="link sm" onClick={() => { onClose(); jump(a.convId, a.messageId); }}>In the thread</button></li>)}</ul>
                </section>
              )}
              {d.documents.length > 0 && (
                <section className="recap-sec"><h3 className="recap-label"><span className="mono">05</span>DOCUMENTS<span className="mono faint">{d.documents.length}</span></h3>
                  <ul className="recap-files">{d.documents.map((x, i) => <li key={i}><Icon name="paperclip" size={14} /><span className="rf-name" translate="no">{x.name}</span><span className="faint" translate="no">{x.who}</span><span className="mono faint">{day(x.at)}</span>{x.fileId && window.dex.openFile && <button className="link sm" onClick={() => void window.dex.openFile!(x.fileId!, x.name).catch(sayProblem)}>{openWords(x.name).label}</button>}</li>)}</ul>
                </section>
              )}
              {d.messages.length > 0 && (
                <section className="recap-sec"><h3 className="recap-label"><span className="mono">06</span>IN THE THREADS<span className="mono faint">{d.messages.length}</span></h3>
                  <ol className="recap-lines">{d.messages.map((m) => <li key={m.id}><span className="mono faint">{day(m.at)}</span><span className="rl-who" translate="no">{m.who}</span><span /><span /><span className="rl-text" translate="no">{m.text}</span><button className="link sm" onClick={() => openSnippet(m)}><Icon name="open" size={12} /></button></li>)}</ol>
                </section>
              )}
              {d.people.length > 0 && (
                <section className="recap-sec"><h3 className="recap-label"><span className="mono">07</span>PEOPLE<span className="mono faint">{d.people.length}</span></h3>
                  <div className="og-people">{d.people.map((p) => <span key={p.userId ?? p.name} className="og-person"><Avatar user={{ id: p.userId ?? p.name, displayName: p.name }} size="sm" /><span><b translate="no">{p.name}</b>{p.guest && <span className="tag mono">GUEST</span>}<span className="faint small">{p.roles.join(' · ')}</span></span></span>)}</div>
                </section>
              )}
            </>
          )}
        </div>
      </section>
    </div>,
    document.body,
  );
}

function Timeline({ events, open }: { events: GraphEvent[]; open: (e: GraphEvent) => void }) {
  return (
    <ol className="og-timeline" aria-label="In time order">
      {events.map((e, i) => (
        <li key={`${e.kind}-${e.id}-${i}`} className={`k-${e.kind}`} style={{ ['--i' as string]: Math.min(i, 20) }}>
          <span className="mono faint og-when">{day(e.at)}</span>
          <button className="og-ev" onClick={() => open(e)}>
            <span className="cap mono">{KIND_LABEL[e.kind]}{e.ref ? ` · ${e.ref}` : ''}</span>
            <span translate="no">{e.text}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

/** The subject's graph: the question in the middle, meetings on the first ring, decisions and action points on the next, documents and people outside; lines for how they connect. */
function Graph({ d, onMeeting, onDecision }: { d: Dossier; onMeeting: (id: string) => void; onDecision: (id: string) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const layout = useMemo(() => {
    type N = { id: string; kind: 'q' | 'meeting' | 'decision' | 'action' | 'document' | 'person'; label: string; x: number; y: number; r: number; go?: () => void };
    const nodes: N[] = [{ id: 'q', kind: 'q', label: d.q, x: 0, y: 0, r: 26 }];
    const ring = <T,>(list: T[], radius: number, offset: number, make: (t: T, x: number, y: number) => N) => list.forEach((t, i) => {
      const a = offset + (i / Math.max(1, list.length)) * Math.PI * 2;
      nodes.push(make(t, Math.cos(a) * radius, Math.sin(a) * radius));
    });
    ring(d.meetings.slice(0, 10), 110, -Math.PI / 2, (m, x, y) => ({ id: `m:${m.occurrenceId}`, kind: 'meeting', label: m.title, x, y, r: 11 + Math.min(6, m.hits.length), go: () => onMeeting(m.occurrenceId) }));
    ring(d.decisions.slice(0, 10), 185, -Math.PI / 2 + 0.25, (r, x, y) => ({ id: `d:${r.id}`, kind: 'decision', label: r.ref, x, y, r: 10, go: () => onDecision(r.id) }));
    ring(d.actions.slice(0, 12), 185, -Math.PI / 2 + 0.6, (a, x, y) => ({ id: `a:${a.id}`, kind: 'action', label: a.ref, x, y, r: 7 }));
    ring(d.documents.slice(0, 10), 255, -Math.PI / 2 + 0.1, (f, x, y) => ({ id: `f:${f.fileId ?? f.name}`, kind: 'document', label: f.name, x, y, r: 6 }));
    ring(d.people.slice(0, 12), 255, -Math.PI / 2 + 0.45, (p, x, y) => ({ id: `p:${p.userId ?? p.name}`, kind: 'person', label: p.name, x, y, r: 9 }));
    const has = new Set(nodes.map((n) => n.id));
    const edges: Array<[string, string]> = [];
    for (const m of d.meetings.slice(0, 10)) edges.push(['q', `m:${m.occurrenceId}`]);
    for (const r of d.decisions.slice(0, 10)) {
      edges.push([r.occurrenceId && has.has(`m:${r.occurrenceId}`) ? `m:${r.occurrenceId}` : 'q', `d:${r.id}`]);
      for (const id of r.actionIds) if (has.has(`a:${id}`)) edges.push([`d:${r.id}`, `a:${id}`]);
      for (const l of r.links) if (has.has(`d:${l.id}`)) edges.push([`d:${r.id}`, `d:${l.id}`]);
      for (const doc of r.documents) if (has.has(`f:${doc.id ?? doc.name}`)) edges.push([`d:${r.id}`, `f:${doc.id ?? doc.name}`]);
    }
    for (const a of d.actions.slice(0, 12)) if (!edges.some((e) => e[1] === `a:${a.id}`)) edges.push([a.occurrenceId && has.has(`m:${a.occurrenceId}`) ? `m:${a.occurrenceId}` : 'q', `a:${a.id}`]);
    for (const f of d.documents.slice(0, 10)) if (!edges.some((e) => e[1] === `f:${f.fileId ?? f.name}`)) edges.push(['q', `f:${f.fileId ?? f.name}`]);
    for (const p of d.people.slice(0, 12)) {
      const spoke = d.meetings.slice(0, 10).filter((m) => m.hits.some((h) => h.who === p.name));
      if (spoke.length) for (const m of spoke) edges.push([`p:${p.userId ?? p.name}`, `m:${m.occurrenceId}`]);
      else edges.push([`p:${p.userId ?? p.name}`, 'q']);
    }
    return { nodes, edges, byId: new Map(nodes.map((n) => [n.id, n])) };
  }, [d, onMeeting, onDecision]);
  const near = useMemo(() => {
    if (!hover) return null;
    const s = new Set([hover]);
    for (const [a, b] of layout.edges) { if (a === hover) s.add(b); if (b === hover) s.add(a); }
    return s;
  }, [hover, layout]);
  return (
    <figure className="og-graph" aria-label="How it connects">
      <svg viewBox="-300 -300 600 600" role="img" aria-label={`${layout.nodes.length - 1} things connected to "${d.q}"`}>
        <circle className="og-ring" r={110} /><circle className="og-ring" r={185} /><circle className="og-ring" r={255} />
        {layout.edges.map(([a, b], i) => { const p = layout.byId.get(a)!, q = layout.byId.get(b)!; return <line key={i} className={`og-edge${near && !(near.has(a) && near.has(b)) ? ' dim' : ''}`} x1={p.x} y1={p.y} x2={q.x} y2={q.y} style={{ ['--i' as string]: i % 30 }} />; })}
        {layout.nodes.map((n, i) => (
          <g key={n.id} className={`og-node k-${n.kind}${near && !near.has(n.id) ? ' dim' : ''}${n.go ? ' go' : ''}`} transform={`translate(${n.x} ${n.y})`} style={{ ['--i' as string]: i % 30 }}
            onMouseEnter={() => setHover(n.id)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(n.id)} onBlur={() => setHover(null)}
            onClick={n.go} tabIndex={n.go ? 0 : -1} role={n.go ? 'button' : undefined} aria-label={n.label} onKeyDown={(e) => { if (e.key === 'Enter') n.go?.(); }}>
            {n.kind === 'decision' ? <rect x={-n.r} y={-n.r} width={n.r * 2} height={n.r * 2} transform="rotate(45)" /> : n.kind === 'meeting' || n.kind === 'document' ? <rect x={-n.r} y={-n.r * 0.75} width={n.r * 2} height={n.r * 1.5} /> : <circle r={n.r} />}
            {(n.kind === 'q' || n.kind === 'decision' || n.kind === 'meeting' || hover === n.id) && <text y={n.r + 12} textAnchor="middle">{n.label.length > 26 ? `${n.label.slice(0, 25)}…` : n.label}</text>}
          </g>
        ))}
      </svg>
      <figcaption className="og-legend"><span className="k-meeting">Meeting</span><span className="k-decision">Decision</span><span className="k-action">Action point</span><span className="k-document">Document</span><span className="k-person">Person</span></figcaption>
    </figure>
  );
}
