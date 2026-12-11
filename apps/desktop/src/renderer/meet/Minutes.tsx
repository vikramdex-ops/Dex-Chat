// The recap's minutes (written on the hub from what was said and typed: core/minutes.ts) and the
// transcript itself, searchable and paged. Each point shows when it was said; the transcript is
// what it was written from, so anyone can check a point against the words.
import { useEffect, useState } from 'react';
import type { AiMinutesState, MeetRecap, Minutes, MinutesPoint, TranscriptLine } from '@dex/core';
import { Icon } from '../ui.tsx';
import { formatTime } from '../time.ts';
import { confirmAction } from '../confirm.tsx';

const hm = (t: number) => formatTime(t);

/** AI minutes: an item linked to another line than the model cited, or one no line says. */
function Check({ c }: { c?: 'line' | 'unsure' }) {
  return c === 'line' ? <span className="rm-status" title="The model cited another line; this is the line that says it">line corrected</span>
    : c === 'unsure' ? <span className="rm-status rm-unsure" title="No line in the transcript says this where the model cited it: check it against the transcript">please check</span> : null;
}

function Points({ list }: { list: MinutesPoint[] }) {
  return <ul>{list.map((p, i) => <li key={i} translate="no">{p.text}{p.status && p.status !== 'approved' && p.check !== 'unsure' ? <span className="rm-status">{p.status === 'rejected' ? 'turned down' : 'not settled'}</span> : null}{p.proposedBy ? <span className="rm-status">{`proposed by ${p.proposedBy}${p.approvedBy ? `, ${p.status === 'rejected' ? 'turned down' : 'approved'} by ${p.approvedBy}` : ''}`}</span> : null}<Check c={p.check} />{p.at ? <span className="mono">{hm(p.at)}</span> : null}</li>)}</ul>;
}

export function MinutesView({ m, written, aiState, aiError, onRules, showingRules, onRedo }: { m: Minutes; written: boolean; aiState?: AiMinutesState; aiError?: string | null; onRules?: () => void; showingRules?: boolean; onRedo?: () => void }) {
  const aiBar = (
    <div className="rm-ai">
      {m.ai ? <span className="tag mono">OFFICE MODEL · {m.ai.model}</span> : aiState === 'queued' || aiState === 'running' ? <span><span className="spinner" style={{ width: 11, height: 11 }} /> The office model is writing the minutes. These are the rule-written ones until then.</span>
        : aiState === 'failed' ? <><span className="tag mono">WRITTEN BY RULES</span><span>{`The office model could not write these${aiError ? `: ${aiError}` : '.'}`}</span></>
        : aiState === 'off' && written ? <><span className="tag mono">WRITTEN BY RULES</span><span>The office language model is off or not downloaded on the hub.</span></> : null}
      {m.ai && <span>{`${m.ai.checked - m.ai.dropped} points checked against the transcript${m.ai.dropped ? ` · ${m.ai.dropped} left out for want of support` : ''}${m.ai.unsure ? ` · ${m.ai.unsure} to check by hand` : ''}`}</span>}
      {onRules && <button className="link sm" onClick={onRules}>{showingRules ? 'Show the office model\'s minutes' : 'Show the rule-written minutes'}</button>}
      {onRedo && aiState !== 'queued' && aiState !== 'running' && <button className="link sm" onClick={onRedo}>Write them again</button>}
    </div>
  );
  if (m.empty) return <p className="faint">{written ? 'Nothing was said or typed that minutes could be written from.' : 'This meeting was not written down, so there are no minutes. The chat and the register are below.'}</p>;
  const heard = m.actions.filter((a) => !a.logged);
  return (
    <div className="recap-minutes">
      {aiBar}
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
          <ul>{heard.map((a, i) => <li key={i} translate="no">{a.task}{a.owner ? ` · ${a.owner}` : ''}{a.due ? ` · due ${a.due}` : ''}<Check c={a.check} />{a.at ? <span className="mono">{hm(a.at)}</span> : null}</li>)}</ul>
        </>
      )}
      {m.questions.length > 0 && <><h4>Open questions</h4><Points list={m.questions} /></>}
      <p className="rm-note"><Icon name="info" size={12} /> {m.ai ? 'Written on the office hub by its own language model; nothing left the office. Every point cites what was said: check it against the transcript below.' : 'Written on the office hub from what was said and typed, by rules. Check a point against the transcript below.'}</p>
    </div>
  );
}

/** What was said aloud, a page at a time; a search asks the hub for the whole of it. */
export function TranscriptView({ r, meId, around, keeper, onDeleted }: { r: MeetRecap; meId: string; around?: number | null; /** may delete anyone's lines (organiser, note-taker, administrator) */ keeper?: boolean; onDeleted?: () => void }) {
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const mayPick = (l: TranscriptLine) => keeper || l.userId === meId;
  const del = async () => {
    if (!picked.size || !(await confirmAction({ title: picked.size === 1 ? 'Delete this line from the transcript?' : `Delete these ${picked.size} lines from the transcript?`, body: 'They are gone for good. The minutes are written again from what is left.', confirm: 'Delete', danger: true }))) return;
    try {
      const res = await window.dex.request('meet.transcript.delete', { occurrenceId: r.occurrence.id, ids: [...picked] });
      setLines((ls) => ls.filter((x) => !picked.has(x.id)));
      setTotal((t) => t - res.deleted);
      setPicked(new Set()); setPicking(false);
      onDeleted?.();
    } catch (e) { setProblem((e as Error).message); }
  };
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
        <button className="btn sm ghost" aria-pressed={picking} onClick={() => { setPicking(!picking); setPicked(new Set()); }}><Icon name="trash" size={13} />{picking ? 'Cancel' : 'Delete lines'}</button>
        {picking && <button className="btn sm danger" disabled={!picked.size} onClick={() => void del()}>{picked.size ? `Delete ${picked.size}` : 'Pick lines'}</button>}
      </div>
      {q && <p className="faint small">{total === 1 ? '1 line matches' : `${total} lines match`}</p>}
      {problem && <p className="recap-problem small" role="alert"><Icon name="warning" size={13} />{problem}</p>}
      <ol className="recap-lines" aria-live="polite">
        {lines.map((l) => (
          <li key={l.id} className={around && Math.abs(l.at - around) < 15_000 ? 'hit' : undefined}>
            {picking && mayPick(l) ? <input type="checkbox" aria-label={`Pick the line at ${hm(l.at)}`} checked={picked.has(l.id)} onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(l.id); else n.delete(l.id); return n; })} /> : <span className="mono faint">{hm(l.at)}</span>}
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
