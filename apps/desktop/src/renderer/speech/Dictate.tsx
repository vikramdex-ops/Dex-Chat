// Dictation in the Dock: press the microphone, speak, and the words are typed into the message
// (written on this PC, a sentence at a time as you pause). Press again, or Esc, to stop.
import { useEffect, useRef, useState } from 'react';
import { Icon, useToast } from '../ui.tsx';
import { dictate, speechAvailable } from './engine.ts';

export function DictateButton({ onText, disabled }: { onText: (text: string) => void; disabled?: boolean }) {
  const toast = useToast();
  const [on, setOn] = useState<'off' | 'starting' | 'on'>('off');
  const [hearing, setHearing] = useState(false);
  const [level, setLevel] = useState(0);
  const [partial, setPartial] = useState('');
  const stopper = useRef<(() => Promise<void>) | null>(null);
  const textRef = useRef(onText);
  textRef.current = onText;
  const stop = async () => {
    const s = stopper.current;
    stopper.current = null;
    setOn('off'); setHearing(false); setLevel(0);
    await s?.().catch(() => {});
  };
  const start = async () => {
    setOn('starting');
    try {
      await window.dex.speech!.ensure();
      // a failure says why, once, instead of words silently not arriving (Hex's Labs: failure notices)
      let told = false;
      stopper.current = await dictate((t) => textRef.current(t), setHearing, (m) => { if (!told) { told = true; toast(`Dictation could not write that down: ${m}`, true); } }, setLevel, setPartial);
      setOn('on');
    } catch (e) { setOn('off'); toast(`Dictation could not start: ${(e as Error).message}`, true); }
  };
  useEffect(() => {
    if (on !== 'on') return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); void stop(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { void stopper.current?.(); }, []);
  if (!speechAvailable()) return null;
  return (
    <button className={`icon-btn dictate${on === 'on' ? ' on' : ''}${hearing ? ' hearing' : ''}`} disabled={disabled || on === 'starting'} aria-pressed={on === 'on'}
      title={on === 'on' ? 'Stop dictation (Esc)' : 'Dictate: speak and the words are typed here (written on this PC)'} aria-label={on === 'on' ? 'Stop dictation' : 'Dictate'}
      onClick={() => void (on === 'on' ? stop() : start())}>
      {on === 'starting' ? <span className="spinner" style={{ width: 14, height: 14 }} /> : <Icon name="edit" size={18} />}
      {on === 'on' && (
        <span className="dictate-pill" aria-live="polite" style={{ ['--lv' as string]: level }}>
          <span className="dictate-meter" aria-hidden="true"><i /><i /><i /></span>
          <span>{hearing ? 'Writing…' : 'Listening'}</span>
          {partial && <span className="dictate-live" translate="no">{partial.length > 60 ? `…${partial.slice(-60)}` : partial}</span>}
        </span>
      )}
    </button>
  );
}
