// The recap's minutes (written on the hub from what was said and typed: core/minutes.ts) and the
// transcript itself, searchable and paged. Each point shows when it was said; the transcript is
// what it was written from, so anyone can check a point against the words.
import { useEffect, useState } from 'react';
import type { MeetRecap, Minutes, MinutesPoint, TranscriptLine } from '@dex/core';
import { Icon } from '../ui.tsx';
import { formatTime } from '../time.ts';

const hm = (t: number) => formatTime(t);

function Points({ list }: { list: MinutesPoint[] }) {
  return <ul>{list.map((p, i) => <li key={i} translate="no">{p.text}{p.at ? <span className="mono">{hm(p.at)}</span> : null}</li>)}</ul>;
}

export function MinutesView({ m, written }: { m: Minutes; written: boolean }) {
  if (m.empty) return <p className="faint">{written ? 'Nothing was said or typed that minutes could be written from.' : 'This meeting was not written down, so there are no minutes. The chat and the register are below.'}</p>;
  const heard = m.actions.filter((a) => !a.logged);
  return (
    <div className="recap-minutes">
      <p className="rm-overview" translate="no">{m.overview}</p>
      {m.speakers.length > 1 && (
        <div className="rm-speakers" aria-label="Who spoke how much">
          {m.speakers.filter((s) => s.share > 0).map((s) => <span key={s.name} translate="no"><i style={{ width: `${Math.max(4, s.share * 0.8)}px` }} />{s.name} {s.share}%</span>)}
        </div>
      )}
      {m.summary.length > 0 && <><h4>Summary</h4><Points list={m.summary} /></>}
      {/* one topic all through: the summary already says it */}
      {m.topics.length > 1 && m.topics.map((t, i) => (
        <div key={i}>
          <h4 translate="no">{t.title}<span className="mono">{hm(t.from)}–{hm(t.to)}</span></h4>
          <Points list={t.points} />
        </div>
      ))}
      {m.decisions.length > 0 && <><h4>Decisions</h4><Points list={m.decisions} /></>}
      {heard.length > 0 && (
        <>
          <h4>Action points heard</h4>
          <ul>{heard.map((a, i) => <li key={i} translate="no">{a.task}{a.owner ? ` · ${a.owner}` : ''}{a.due ? ` · due ${a.due}` : ''}{a.at ? <span className="mono">{hm(a.at)}</span> : null}</li>)}</ul>
        </>
      )}
      {m.questions.length > 0 && <><h4>Open questions</h4><Points list={m.questions} /></>}
      <p className="rm-note"><Icon name="info" size={12} /> Written on the office hub from what was said and typed, without an AI service. Check a point against the transcript below.</p>
    </div>
  );
}

/** What was said aloud, a page at a time; a search asks the hub for the whole of it. */
export function TranscriptView({ r, meId, around }: { r: MeetRecap; meId: string; around?: number | null }) {
  const first = r.transcript!;
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<TranscriptLine[]>(first.lines);
  const [next, setNext] = useState(first.next);
  const [total, setTotal] = useState(first.total);
  const [q, setQ] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const id = r.occurrence.id;
  useEffect(() => { if (around) setOpen(true); }, [around]);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      if (!q.trim()) { setLines(first.lines); setNext(first.next); setTotal(first.total); return; }
      void window.dex.request('meet.transcript', { occurrenceId: id, q }).then((p) => { setLines(p.lines); setNext(p.next); setTotal(p.total); setProblem(null); }).catch((e: Error) => setProblem(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [q, open]); // eslint-disable-line react-hooks/exhaustive-deps
  const more = () => { if (next) void window.dex.request('meet.transcript', { occurrenceId: id, after: next, q }).then((p) => { setLines((l) => [...l, ...p.lines]); setNext(p.next); setProblem(null); }).catch((e: Error) => setProblem(e.message)); };
  const copy = async () => {
    // the whole of it, not only the pages shown
    const all: TranscriptLine[] = [];
    let after: string | undefined;
    for (let i = 0; i < 40; i++) {
      const p = await window.dex.request('meet.transcript', { occurrenceId: id, after });
      all.push(...p.lines);
      if (!p.next) break;
      after = p.next;
    }
    await navigator.clipboard.writeText(all.map((l) => `${hm(l.at)} ${l.name}${l.guest ? ' (guest)' : ''}: ${l.text}`).join('\n'));
  };
  return (
    <details className="recap-chat recap-transcript" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>{open ? 'Hide the transcript' : `Show the transcript (${first.total} ${first.total === 1 ? 'line' : 'lines'})`}</summary>
      <div className="row-actions" style={{ justifyContent: 'flex-start' }}>
        <input className="input sm" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search what was said, or a name" aria-label="Search the transcript" />
        <button className="btn sm ghost" onClick={() => void copy().catch((e: Error) => setProblem(e.message))}><Icon name="copy" size={13} />Copy it all</button>
      </div>
      {q && <p className="faint small">{total === 1 ? '1 line matches' : `${total} lines match`}</p>}
      {problem && <p className="recap-problem small" role="alert"><Icon name="warning" size={13} />{problem}</p>}
      <ol className="recap-lines" aria-live="polite">
        {lines.map((l) => (
          <li key={l.id} className={around && Math.abs(l.at - around) < 15_000 ? 'hit' : undefined}>
            <span className="mono faint">{hm(l.at)}</span>
            <span className="rl-who" translate="no">{l.userId === meId ? 'You' : l.name}</span>
            {l.guest ? <span className="tag mono">GUEST</span> : <span />}
            <span />
            <span className="rl-text selectable" translate="no">{l.text}</span>
            <span />
          </li>
        ))}
        {!lines.length && <li className="faint">{q ? 'Nothing matches.' : 'Nothing was said aloud, or it was not written down.'}</li>}
      </ol>
      {next && <button className="btn sm" onClick={more}>Show more</button>}
    </details>
  );
}
