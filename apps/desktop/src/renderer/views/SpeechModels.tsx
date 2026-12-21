// The speech model chooser (Preferences ▸ Speech): the three to choose from side by side, as
// columns you compare (the best of each row in bold, the one in use lit), and the rest as a list
// one step away. Downloading fills its own button; the one in use shows a live dot. Opens and
// moves with the soft spring Hex uses; still under reduced motion.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { SPEECH_MODELS, sizeLabel, waitLabel } from '../../shared/speech-models.ts';
import type { SpeechModel } from '../../shared/speech-models.ts';
import { Icon, useToast } from '../ui.tsx';
import { useSpeechState } from '../speech/engine.ts';
import { confirmAction } from '../confirm.tsx';
import './speechmodels.css';

const speed = (rtf: number) => { const x = 1 / rtf; return x < 1.5 ? 'About as fast as speech' : `${x < 3 ? x.toFixed(1) : Math.round(x)}× faster than speech`; };
const ROWS: Array<{ label: string; value: (m: SpeechModel) => string; best: (list: SpeechModel[]) => SpeechModel | null }> = [
  { label: 'Wait when you stop', value: (m) => waitLabel(m.rtf), best: (l) => [...l].sort((a, b) => a.rtf - b.rtf)[0] ?? null },
  { label: 'Speed on an office PC', value: (m) => speed(m.rtf), best: (l) => [...l].sort((a, b) => a.rtf - b.rtf)[0] ?? null },
  { label: 'Languages', value: (m) => m.languages, best: (l) => [...l].sort((a, b) => (parseInt(b.languages) || 1) - (parseInt(a.languages) || 1))[0] ?? null },
  { label: 'Size', value: (m) => (m.bundled ? `${sizeLabel(m.sizeMb)} · with the app` : sizeLabel(m.sizeMb)), best: (l) => [...l].sort((a, b) => a.sizeMb - b.sizeMb)[0] ?? null },
];

export function ModelChooser({ onClose }: { onClose: () => void }) {
  const s = useSpeechState();
  const toast = useToast();
  const [view, setView] = useState<'main' | 'all'>('main');
  const featured = SPEECH_MODELS.filter((m) => m.featured);
  const more = SPEECH_MODELS.filter((m) => !m.featured);
  const installed = new Set(s?.installed ?? []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.scrim')) { e.preventDefault(); if (view === 'all') setView('main'); else onClose(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [view, onClose]);
  const use = (m: SpeechModel) => void window.dex.speech!.choose(m.id).then(() => toast(`${m.name} is in use`)).catch((e: Error) => toast(e.message, true));
  const remove = (m: SpeechModel) => void confirmAction({ title: `Remove ${m.name} from this PC? It can be downloaded again.`, confirm: 'Remove', danger: true }).then((ok) => {
    if (ok) void window.dex.speech!.remove(m.id).catch((e: Error) => toast(e.message, true));
  });
  /** In use (live dot), loading, a percentage filling its own button, Use, or Download. */
  const action = (m: SpeechModel) => {
    const dl = s?.downloading?.id === m.id ? s.downloading : null;
    if (dl) {
      const pct = Math.round((dl.received / Math.max(1, dl.total)) * 100);
      return <span className="smc-fill" style={{ ['--p' as string]: `${pct}%` }} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`Downloading ${m.name}`}><span>Downloading</span><span className="smc-size">{`${pct}%`}</span></span>;
    }
    if (m.id === s?.model) return <span className={`smc-inuse${s?.loading ? ' loading' : ''}`}><i />{s?.loading ? 'Loading' : 'In use'}</span>;
    if (installed.has(m.id)) return <button className="btn sm smc-btn" onClick={() => use(m)}>Use</button>;
    return <button className="btn sm smc-btn" disabled={!!s?.downloading} onClick={() => use(m)} aria-label={`Download ${m.name}, ${sizeLabel(m.sizeMb)}`}><span className="smc-dl"><Icon name="download" size={13} />Download</span><span className="smc-size">{sizeLabel(m.sizeMb)}</span></button>;
  };
  return createPortal(
    <div className="smc-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="smc" role="dialog" aria-modal="true" aria-label="Speech model">
        <header className="smc-head">
          {view === 'all' ? <button className="icon-btn" onClick={() => setView('main')} aria-label="Back to the main models"><Icon name="back" size={16} /></button> : null}
          <div>
            <h2>{view === 'all' ? 'More speech models' : 'Speech model'}</h2>
            <p className="faint">Writes meetings, voice notes and dictation on this PC. Nothing said ever leaves it to be written.</p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close" title="Close (Esc)"><Icon name="x" size={16} /></button>
        </header>

        {view === 'main' ? (
          <div className="smc-body" key="main">
            <div className="smc-grid" role="table" aria-label="The speech models side by side" style={{ ['--n' as string]: featured.length }}>
              <div role="row" className="smc-r smc-heads">
                <span role="columnheader" className="smc-label" />
                {featured.map((m) => (
                  <span role="columnheader" key={m.id} className={`smc-col${m.id === s?.model ? ' in-use' : ''}`}>
                    <span className="smc-tag">{m.recommended ? 'Recommended' : m.engine === 'flex' ? 'Indian languages' : m.multilingual ? 'Many languages' : ''}</span>
                    <b>{m.name}</b>
                    <span className="smc-blurb">{m.blurb}</span>
                  </span>
                ))}
              </div>
              {ROWS.map((r) => {
                const best = r.best(featured);
                return (
                  <div role="row" className="smc-r" key={r.label}>
                    <span role="rowheader" className="smc-label">{r.label}</span>
                    {featured.map((m) => <span role="cell" key={m.id} className={`smc-col${m.id === s?.model ? ' in-use' : ''}${best?.id === m.id ? ' best' : ''}`}>{r.value(m)}</span>)}
                  </div>
                );
              })}
              <div role="row" className="smc-r smc-acts">
                <span role="rowheader" className="smc-label" />
                {featured.map((m) => (
                  <span role="cell" key={m.id} className={`smc-col${m.id === s?.model ? ' in-use' : ''}`}>
                    {action(m)}
                    {installed.has(m.id) && !m.bundled && m.id !== s?.model && <button className="link sm" onClick={() => remove(m)}>Remove</button>}
                  </span>
                ))}
              </div>
            </div>
            <button className="smc-more" onClick={() => setView('all')}><span>{`${more.length} more models`}</span><Icon name="chevron" size={14} /></button>
          </div>
        ) : (
          <div className="smc-body smc-list" key="all">
            {SPEECH_MODELS.map((m) => (
              <div key={m.id} className={`smc-item${m.id === s?.model ? ' in-use' : ''}`}>
                <div className="smc-item-name"><b>{m.name}</b>{m.recommended && <span className="smc-tag">Recommended</span>}<span className="smc-blurb">{m.blurb}</span></div>
                <span className="smc-item-k"><span className="faint">Languages</span>{m.languages}</span>
                <span className="smc-item-k"><span className="faint">Wait</span>{waitLabel(m.rtf)}</span>
                <span className="smc-item-k"><span className="faint">Size</span>{sizeLabel(m.sizeMb)}</span>
                <span className="smc-item-act">{action(m)}{installed.has(m.id) && !m.bundled && m.id !== s?.model && <button className="link sm" onClick={() => remove(m)}>Remove</button>}</span>
              </div>
            ))}
          </div>
        )}
        <footer className="smc-foot faint">Speeds were measured on an office PC's processor (an i7-6700); a newer PC writes sooner. A download comes once and stays on this PC: Cohere Transcribe 2 Nano and Indic Transcribe Flex from your office's hub, on the office network; the others from Hugging Face. Your vocabulary helps every model. {SPEECH_MODELS.filter((m) => m.credit).map((m) => m.credit).join('. ')}.</footer>
      </section>
    </div>,
    document.body,
  );
}
