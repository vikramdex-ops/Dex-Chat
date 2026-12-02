// Preferences ▸ Speech: the model that writes speech down on this PC (meetings, voice notes,
// dictation), chosen the way you compare drawings: three side by side, more behind a row. Speeds
// are measured on an office PC; the one in use ships with the app, the others download once.
import { useState } from 'react';
import { DEFAULT_SPEECH_MODEL, SPEECH_MODELS, sizeLabel, waitLabel } from '../../shared/speech-models.ts';
import type { SpeechModel } from '../../shared/speech-models.ts';
import { Dialog, Icon, useToast } from '../ui.tsx';
import { dictationPrefs, setDictationPref, speechAvailable, useSpeechState } from '../speech/engine.ts';
import { Toggle } from '../ui.tsx';
import { confirmAction } from '../confirm.tsx';
import { VocabFileButtons } from '../speech/vocabfile.tsx';

const LANGS: Array<[string, string]> = [['', 'Detect'], ['en', 'English'], ['hi', 'Hindi'], ['ta', 'Tamil'], ['mr', 'Marathi'], ['te', 'Telugu'], ['kn', 'Kannada'], ['bn', 'Bengali'], ['gu', 'Gujarati'], ['ar', 'Arabic'], ['de', 'German'], ['fr', 'French'], ['es', 'Spanish']];

export function SpeechSettings() {
  const s = useSpeechState();
  const [choosing, setChoosing] = useState(false);
  const [words, setWords] = useState<string | null>(null);
  const toast = useToast();
  if (!speechAvailable()) return null;
  const model = SPEECH_MODELS.find((m) => m.id === (s?.model ?? DEFAULT_SPEECH_MODEL)) ?? SPEECH_MODELS[0];
  const dl = s?.downloading;
  const vocab = words ?? (s?.vocabulary ?? []).join('\n');
  const saveWords = () => {
    if (words === null) return;
    void window.dex.speech!.setWords(words.split('\n'), null).then(() => { setWords(null); toast('Vocabulary saved'); }).catch((e: Error) => toast(e.message, true));
  };
  return (
    <section>
      <h3>Speech</h3>
      <div className="setting">
        <Icon name="mic" className="lead" />
        <div className="txt">
          <div>Speech model</div>
          <div className="faint">Writes meetings, voice notes and dictation down on this PC. Nothing said is sent anywhere to be written.</div>
          {dl && <div className="faint mono">{`Downloading ${SPEECH_MODELS.find((m) => m.id === dl.id)?.name ?? ''} · ${Math.round((dl.received / Math.max(1, dl.total)) * 100)}%`}</div>}
          {s?.error && !dl && <div className="faint" role="alert"><Icon name="warning" size={12} /> {s.error}</div>}
        </div>
        <button className="btn" onClick={() => setChoosing(true)}>{model.name}<Icon name="chevron" size={12} /></button>
      </div>
      {model.multilingual && (
        <div className="setting">
          <Icon name="globe" className="lead" />
          <div className="txt"><div>Language</div><div className="faint">What you usually speak. Detect works it out each time, a little slower.</div></div>
          <select className="input" style={{ width: 'auto' }} value={s?.language ?? ''} onChange={(e) => void window.dex.speech!.setWords(null, e.target.value)}>
            {LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
      )}
      <div className="setting" style={{ alignItems: 'flex-start' }}>
        <Icon name="reference" className="lead" />
        <div className="txt">
          <div>Your vocabulary</div>
          <div className="faint">Names and words the model should write your way, one per line: people, clients, project codes. Colleagues' names and the office's list are known already.</div>
          <textarea className="input" rows={4} style={{ marginTop: 6, width: '100%', maxWidth: 420 }} value={vocab} onChange={(e) => setWords(e.target.value)} placeholder={'FST/P12513\nMeera\nIsometric'} aria-label="Your vocabulary" />
          {words !== null && <div className="row-actions" style={{ justifyContent: 'flex-start' }}><button className="btn primary sm" onClick={saveWords}>Save</button><button className="btn ghost sm" onClick={() => setWords(null)}>Cancel</button></div>}
          {words === null && <VocabFileButtons name="My vocabulary" words={s?.vocabulary ?? []} onImport={(merged) => void window.dex.speech!.setWords(merged, null).catch((e: Error) => toast(e.message, true))} />}
        </div>
      </div>
      <DictationPrefs />
      {choosing && <ModelChooser onClose={() => setChoosing(false)} />}
    </section>
  );
}

function ModelChooser({ onClose }: { onClose: () => void }) {
  const s = useSpeechState();
  const toast = useToast();
  const [more, setMore] = useState(false);
  const list = more ? SPEECH_MODELS : SPEECH_MODELS.filter((m) => m.featured);
  const installed = new Set(s?.installed ?? []);
  const use = (m: SpeechModel) => {
    void window.dex.speech!.choose(m.id).then(() => toast(`${m.name} is in use`)).catch((e: Error) => toast(e.message, true));
  };
  const remove = (m: SpeechModel) => void confirmAction({ title: `Remove ${m.name} from this PC? It can be downloaded again.`, confirm: 'Remove', danger: true }).then((ok) => {
    if (ok) void window.dex.speech!.remove(m.id).catch((e: Error) => toast(e.message, true));
  });
  return (
    <Dialog title="Speech model" onClose={onClose}>
      <div className="speech-models" role="table" aria-label="Speech models" style={{ ["--cols" as string]: list.length }}>
        <div role="row" className="sm-row sm-head">
          <span role="columnheader" />
          {list.map((m) => (
            <span role="columnheader" key={m.id} className={m.id === s?.model ? 'in-use' : ''}>
              {m.recommended ? <span className="sm-tag">Recommended</span> : m.multilingual ? <span className="sm-tag faint">Many languages</span> : <span className="sm-tag" />}
              <b>{m.name}</b>
              <span className="faint">{m.blurb}</span>
            </span>
          ))}
        </div>
        <Row label="Wait when you stop" list={list} cell={(m) => waitLabel(m.rtf)} />
        <Row label="Speed (per second of speech)" list={list} cell={(m) => `${m.rtf.toFixed(2)} s`} />
        <Row label="Languages" list={list} cell={(m) => m.languages} />
        <Row label="Size" list={list} cell={(m) => (m.bundled ? `${sizeLabel(m.sizeMb)} · comes with the app` : sizeLabel(m.sizeMb))} />
        <div role="row" className="sm-row">
          <span role="rowheader" />
          {list.map((m) => {
            const dl = s?.downloading?.id === m.id ? s.downloading : null;
            return (
              <span role="cell" key={m.id} className={m.id === s?.model ? 'in-use' : ''}>
                {m.id === s?.model && !dl ? <span className="sm-inuse"><i />{s?.ready ? 'In use' : 'Loading'}</span>
                  : dl ? <span className="mono">{Math.round((dl.received / Math.max(1, dl.total)) * 100)}%</span>
                  : installed.has(m.id) ? <button className="btn sm" onClick={() => use(m)}>Use</button>
                  : <button className="btn sm" disabled={!!s?.downloading} onClick={() => use(m)}>Download {sizeLabel(m.sizeMb)}</button>}
                {installed.has(m.id) && !m.bundled && m.id !== s?.model && <button className="link sm" onClick={() => remove(m)}>Remove</button>}
              </span>
            );
          })}
        </div>
      </div>
      <button className="link" style={{ marginTop: 10 }} onClick={() => setMore(!more)}>{more ? 'Fewer models' : `${SPEECH_MODELS.length - list.length} more models`}</button>
      <p className="faint small" style={{ marginTop: 8 }}>Speeds were measured on an office PC's processor; a faster PC writes sooner. Downloads come once from Hugging Face and stay on this PC.</p>
    </Dialog>
  );
}

function Row({ label, list, cell }: { label: string; list: SpeechModel[]; cell: (m: SpeechModel) => string }) {
  const s = useSpeechState();
  return (
    <div role="row" className="sm-row">
      <span role="rowheader" className="faint">{label}</span>
      {list.map((m) => <span role="cell" key={m.id} className={m.id === s?.model ? 'in-use' : ''}>{cell(m)}</span>)}
    </div>
  );
}

/** Dictation in the Dock: spoken formatting and filler words (from Hex's Labs), both on to start with. */
function DictationPrefs() {
  const [p, setP] = useState(dictationPrefs);
  const flip = (k: 'formatting' | 'fillers', v: boolean) => { setDictationPref(k, v); setP(dictationPrefs()); };
  return (
    <>
      <div className="setting">
        <Icon name="edit" className="lead" />
        <div className="txt"><div>Spoken formatting when dictating</div><div className="faint">Say "new line", "new paragraph", "open quote" and "close quote" (or "quote" … "unquote") and the marks are typed instead.</div></div>
        <Toggle label="Spoken formatting when dictating" checked={p.formatting} onChange={(v) => flip('formatting', v)} />
      </div>
      <div className="setting">
        <Icon name="edit" className="lead" />
        <div className="txt"><div>Leave out "um" and "uh" when dictating</div><div className="faint">English only. Words like "umbrella" or "error" are left alone.</div></div>
        <Toggle label="Leave out um and uh when dictating" checked={p.fillers} onChange={(v) => flip('fillers', v)} />
      </div>
    </>
  );
}
