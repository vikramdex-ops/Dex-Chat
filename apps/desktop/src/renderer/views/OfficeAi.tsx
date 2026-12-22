// Control room ▸ Policies ▸ Rooms: the office language model on the hub, laid out like the
// speech model chooser. The switch; the models as cards with what our own benchmark found (three
// piping meetings with known answers, an office PC's processor); and the three things that make it
// ready (the engine beside the hub, the model, search by meaning) as steps that tick off, with the
// download filling its own bar.
import { useEffect, useState } from 'react';
import type { AiStatus, OfficePolicy } from '@dex/core';
import { Icon, Toggle } from '../ui.tsx';
import { formatDateTime } from '../time.ts';
import './officeai.css';

/** What the benchmark found for each model (docs/MEETINGS.md, "Measured"). */
const FOUND: Record<string, { line: string; note: string; recommended?: boolean }> = {
  'gemma4-26b-a4b': { line: 'Every decision, action and trap right in all three test meetings; a 1-hour and a 3-hour meeting read whole, their storyline right', note: 'Minutes about 15 minutes after a 1-hour meeting ends, 25 to 30 after 3 hours. Needs about 13.5 GB of the hub\'s memory (14.5 GB for a 3-hour meeting)', recommended: true },
  'qwen3-4b-2507': { line: 'Missed 3 of 8 decisions and 4 of 6 traps (a turned-down proposal, a person only mentioned)', note: 'Small: 2.5 GB, for a hub with little memory' },
  'phi4-mini': { line: 'Close: one proposer, one owner and one date wrong', note: 'About as fast as Qwen3 4B' },
  'qwen3.5-4b': { line: 'Not measured yet with its thinking turned off', note: 'Newer; about a third slower on a processor' },
  'qwen3.5-2b': { line: 'Not measured yet with its thinking turned off', note: 'The smallest; for a hub with little memory' },
};
const gb = (n: number) => `${(n / 1e9).toFixed(1)} GB`;

export function OfficeAi({ p, save }: { p: OfficePolicy; save: (patch: Partial<OfficePolicy>) => void }) {
  const [s, setS] = useState<AiStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  // read again when another model is chosen: whether it is ready is that model's own
  useEffect(() => { void window.dex.request('admin.ai.get', {}).then(setS).catch((e: Error) => setProblem(e.message)); }, [p.aiModel]);
  useEffect(() => {
    return window.dex.onHubEvent((name, data) => { if (name === 'admin.ai') setS(data as AiStatus); });
  }, []);
  const on = p.aiMinutes !== false;
  const chosen = p.aiModel ?? s?.model;
  // until the hub answers about the chosen model, what it said about the one before does not count
  const ready = !!s?.ready && s.model === chosen;
  const nameOf = (id: string | null | undefined) => s?.models.find((m) => m.id === id)?.name ?? 'another model';
  const lastByOther = !!s?.last?.model && s.last.model !== chosen;
  const dl = s?.downloading ?? null;
  const edl = s?.embed?.downloading ?? null;
  const download = () => void window.dex.request('admin.ai.download', {}).then(setS).catch((e: Error) => setProblem(e.message));
  const move = (dir: string) => { setProblem(null); void window.dex.request('admin.ai.folder', { dir }).then((r) => { setS(r); setFolder(null); }).catch((e: Error) => setProblem(e.message)); };
  const mv = s?.moving ?? null;
  // the models may run on an office PC instead of the hub's (only the PC an administrator sits at can be chosen)
  const pc = s?.pc ?? null;
  const where = pc ? pc.name : 'the hub';
  const runOn = (here: boolean) => { setProblem(null); setFolder(null); void window.dex.request('admin.ai.pc', { here }).then(setS).catch((e: Error) => setProblem(e.message)); };
  const step = (done: boolean, busy: { received: number; total: number } | null, title: string, detail: string) => (
    <li className={`oai-step${done ? ' done' : ''}${busy ? ' busy' : ''}`}>
      <span className="oai-mark" aria-hidden="true">{done ? <Icon name="check" size={12} /> : null}</span>
      <span className="oai-step-text"><b>{title}</b><span className="faint">{detail}</span>
        {busy && <span className="oai-bar" role="progressbar" aria-valuenow={Math.round((busy.received / Math.max(1, busy.total)) * 100)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${(busy.received / Math.max(1, busy.total)) * 100}%` }} /></span>}
      </span>
      {busy && <span className="mono oai-pct">{Math.round((busy.received / Math.max(1, busy.total)) * 100)}%</span>}
    </li>
  );
  return (
    <div className={`oai${on ? '' : ' off'}`}>
      <div className="setting">
        <div className="txt">
          <div>Write minutes with the office language model</div>
          <div className="faint">A small open model on this hub writes each meeting's minutes and its decisions from the transcript. Every point is checked against the words it cites; a decision gets its DEC number only when someone in the meeting's thread records it. Nothing leaves the hub. Off, or until the model is downloaded, the minutes are written by rules.</div>
        </div>
        <Toggle label="Write minutes with the office language model" checked={on} onChange={(v) => save({ aiMinutes: v })} />
      </div>
      {s && on && (
        <>
          <div className="oai-models" role="radiogroup" aria-label="Office language model">
            {s.models.map((m) => {
              const f = FOUND[m.id];
              const sel = m.id === chosen;
              return (
                <button key={m.id} role="radio" aria-checked={sel} className={`oai-card${sel ? ' sel' : ''}`} onClick={() => { if (!sel) save({ aiModel: m.id }); }}>
                  <span className="oai-tag">{f?.recommended ? 'Recommended' : sel ? 'Chosen' : ''}</span>
                  <b>{m.name}</b>
                  <span className="oai-meta mono">{m.params} · {gb(m.size)} · {m.license}</span>
                  {f && <span className="oai-found">{f.line}</span>}
                  {f && <span className="faint oai-note">{f.note}</span>}
                </button>
              );
            })}
          </div>
          <ol className="oai-steps" aria-label="What makes it ready">
            {step(pc ? pc.online : true, null, `Runs on ${where}`, !pc ? 'This hub writes the minutes itself' : pc.online ? 'Connected. It must be on, with Dexterity Connect running, when a meeting ends' : 'Not connected from the office: the rules write the minutes until it is')}
            {step(s.engine, null, `The engine on ${where}`, s.engine ? `llama.cpp (llama-server), installed with ${pc ? 'Dexterity Connect' : 'the hub'}` : pc ? 'Not found: update Dexterity Connect on that PC' : 'Not found beside the hub: reinstall the hub with this version')}
            {step(ready, dl, `${s.models.find((m) => m.id === chosen)?.name ?? 'The model'}`, ready ? (s.running ? `Ready · running${s.queued ? ` · ${s.queued} waiting` : ''}` : 'Ready · reads along while a meeting is written down, writes the minutes when it ends, stops after 10 minutes unused') : dl ? `Downloading ${gb(dl.total)} from Hugging Face, checked against its SHA-256` : 'Not downloaded yet')}
            {step(!!s.embed?.ready, edl, 'Search by meaning', s.embed?.ready ? 'nomic-embed-text v1.5 · Office memory finds subjects said in other words' : edl ? 'Downloading 146 MB' : 'nomic-embed-text v1.5, 146 MB, Apache-2.0 · downloads with the model')}
            {ready && step(s.last?.state === 'done' && !lastByOther, null, 'In use',
              !s.last || (lastByOther && s.last.state !== 'done') ? 'No meeting has been written by it yet. It writes when a meeting that was written down ends.'
                : s.last.state === 'running' ? `Writing the minutes of "${s.last.title}" now (${s.last.lines ?? 0} lines)`
                  : s.last.state === 'queued' ? `The minutes of "${s.last.title}" are waiting for it`
                    : s.last.state === 'done' ? `${lastByOther ? `No meeting has been written by it yet. ${nameOf(s.last.model)} last wrote` : 'Last wrote'} the minutes of "${s.last.title}" on ${formatDateTime(s.last.at, { day: 'numeric', month: 'short' })} (${s.last.lines ?? 0} lines)`
                      : s.last.state === 'failed' ? `Could not write the minutes of "${s.last.title}": ${s.last.error ?? 'no reason given'}. The rules wrote them.`
                        : `"${s.last.title}" was written by rules: the model was off or not ready when it ended`)}
          </ol>
          <div className="oai-act">
            <button className="btn" onClick={() => runOn(true)}>Run the models on this PC</button>
            {pc && <button className="btn" onClick={() => runOn(false)}>Run them on the hub again</button>}
            <span className="faint small">Meetings' words go to that PC over the office network only. It needs the model's memory free: 13.4 GB for Gemma 4 26B-A4B.</span>
          </div>
          <div className="oai-act">
            <label className="faint small" htmlFor="oai-folder">{`Models folder on ${where}`}</label>
            <input id="oai-folder" className="input mono" style={{ flex: '1 1 260px' }} value={folder ?? s.dir ?? ''} disabled={!!mv || !!dl || !!edl} onChange={(e) => setFolder(e.target.value)} spellCheck={false} />
            {folder !== null && folder.trim() !== (s.dir ?? '') && <button className="btn" disabled={!!mv || !!dl || !!edl} onClick={() => move(folder)}>Move the models here</button>}
            {mv && <span className="faint small" role="status">Moving · {Math.round((mv.received / Math.max(1, mv.total)) * 100)}% of {gb(mv.total)}</span>}
          </div>
          {s.engine && (!ready || !s.embed?.ready) && !dl && !edl && !mv && (
            <div className="oai-act"><button className="btn primary" onClick={download}><Icon name="download" size={14} />{`Download (${gb((ready ? 0 : (s.models.find((m) => m.id === chosen)?.size ?? 0)) + (s.embed?.ready ? 0 : 146e6))})`}</button><span className="faint small">{`Once, to ${where}. A model already in the folder is checked, not downloaded again.`}</span></div>
          )}
          {s.error && <p className="oai-problem" role="alert"><Icon name="warning" size={13} /> {s.error}</p>}
        </>
      )}
      {problem && <p className="oai-problem" role="alert">{problem}</p>}
    </div>
  );
}
