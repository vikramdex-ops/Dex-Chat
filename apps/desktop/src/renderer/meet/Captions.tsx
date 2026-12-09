// Captions and live chapters, for the person who turns them on (Hex's Labs, in each person's own
// app): the meeting's lines as the PCs write them, at the foot of the stage, and the subjects it
// has moved through so far, from the same topic rules as the minutes. Nobody else sees a change;
// it is remembered on this PC and starts off.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { writeMinutes } from '@dex/core';
import type { RoomInfo, TranscriptLine } from '@dex/core';
import { formatTime } from '../time.ts';
import { speechAvailable, useSpeechState } from '../speech/engine.ts';
import { useScribe } from '../speech/meeting.ts';
import { speechModel } from '../../shared/speech-models.ts';
import { Icon } from '../ui.tsx';
import './captions.css';

const KEY = 'dex.captions';
const subs = new Set<() => void>();
const read = (): boolean => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
let on = read();
export function setCaptions(v: boolean): void { on = v; try { localStorage.setItem(KEY, v ? '1' : '0'); } catch { /* this session only */ } for (const f of subs) f(); }
export const useCaptionsOn = (): boolean => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => on);

/** Whether this meeting is being written down, and how this PC stands. Captions, chapters, heard
 *  action points and the minutes all come from the written lines, so the stage says it in words. */
function useWriting(room: RoomInfo, meDevice: string): { kind: 'off' | 'writing' | 'loading' | 'failed' | 'other' | 'starting'; label: string; detail: string } {
  const s = useSpeechState();
  if (!room.transcribe) return { kind: 'off', label: 'NOT WRITTEN DOWN', detail: 'Nothing said here is written down, so there are no captions, heard action points or spoken minutes. Either this is a call in an encrypted Direct conversation (not written down unless everyone in it agrees: \"Write it down\" on the room sheet asks them), or the office has turned it off. A meeting started from Meet, the Calendar or a Space is written down.' };
  if (room.participants.some((p) => p.deviceId === meDevice && p.stt)) return { kind: 'writing', label: 'WRITING', detail: 'This PC writes down what you say, with its own speech model. Nothing leaves the office. Captions, chapters, heard action points and the minutes come from these lines.' };
  // a phone or a browser has no speech model of its own: a desktop app in the meeting writes for it
  if (!speechAvailable()) return room.participants.some((p) => p.stt) ? { kind: 'other', label: 'WRITTEN BY A PC', detail: 'A desktop app in the meeting writes the lines.' } : { kind: 'starting', label: 'WAITING FOR A PC', detail: 'A desktop app in the meeting writes the lines; none is ready yet.' };
  if (s?.downloading) return { kind: 'loading', label: 'DOWNLOADING SPEECH MODEL', detail: `The speech model is downloading (${Math.round((s.downloading.received / Math.max(1, s.downloading.total)) * 100)}%).` };
  if (s?.error) return { kind: 'failed', label: 'NOT WRITING', detail: `This PC's speech model did not start: ${s.error} It is tried again every 20 seconds.` };
  if (!s || s.loading || s.ready) return { kind: 'loading', label: 'LOADING SPEECH MODEL', detail: 'The speech model on this PC is loading; it takes a few seconds.' };
  if (room.participants.some((p) => p.stt)) return { kind: 'other', label: 'WRITTEN BY ANOTHER PC', detail: 'Another PC in the meeting writes the lines.' };
  return { kind: 'starting', label: 'STARTING TO WRITE', detail: 'The speech model on this PC is starting.' };
}

/** The tag beside the meeting's kind: is it written down, and is this PC writing. */
export function WrittenTag({ room, meDevice }: { room: RoomInfo; meDevice: string }) {
  const w = useWriting(room, meDevice);
  if (!room.occurrenceId) return null;
  return <span className={`tb-kind mono written-tag ${w.kind}`} title={w.detail} role="status">{w.kind === 'writing' && <i aria-hidden="true" />}{w.label}</span>;
}

/**
 * The scribe on the stage: a small dock that shows the meeting being written down as it happens.
 * Its bars move while this PC listens and quicken while a stretch of speech is being written; it
 * counts the lines; opened, it says which models do the work, where (this PC, the hub), and what
 * comes of it (captions, chapters, heard action points, the minutes when the meeting ends).
 */
export function ScribeDock({ room, meDevice }: { room: RoomInfo; meDevice: string }) {
  const w = useWriting(room, meDevice);
  const s = useSpeechState();
  const sc = useScribe();
  const captions = useCaptionsOn();
  const [open, setOpen] = useState(false);
  if (!room.occurrenceId) return null;
  const model = speechModel(s?.model).name;
  const busy = w.kind === 'writing' && sc.busy > 0;
  const word = w.kind === 'writing' ? (busy ? 'Writing' : 'Listening') : w.kind === 'loading' || w.kind === 'starting' ? 'Starting' : w.kind === 'failed' ? 'Not writing' : w.kind === 'other' ? 'Written by another PC' : 'Not written down';
  return (
    <div className={`scribe ${w.kind}${busy ? ' busy' : ''}${open ? ' open' : ''}`}>
      <button className="scribe-pill" aria-expanded={open} onClick={() => setOpen(!open)} title={w.detail}>
        <span className="scribe-bars" aria-hidden="true"><i /><i /><i /><i /><i /></span>
        <span className="mono scribe-cap">SCRIBE</span>
        <span className="scribe-word" role="status">{word}</span>
        {w.kind === 'writing' && sc.lines > 0 && <span className="mono scribe-n" title="Lines this PC has written in this meeting">{sc.lines}</span>}
      </button>
      {open && (
        <div className="scribe-panel" role="dialog" aria-label="How this meeting is written down">
          <ol>
            <li className={w.kind === 'writing' ? 'ok' : w.kind === 'failed' || w.kind === 'off' ? 'bad' : 'wait'}>
              <b>Speech to text · on this PC</b>
              <span>{room.transcribe ? `${model}: ${w.kind === 'writing' ? (busy ? 'writing what was just said' : 'loaded, listening to your microphone') : w.kind === 'failed' ? 'did not start' : w.kind === 'other' ? 'another PC writes the lines' : 'loading'}` : 'Off for this call'}</span>
              {w.kind !== 'writing' && <span className="faint small">{w.detail}</span>}
              {w.kind === 'writing' && sc.last && <span className="scribe-last" translate="no">“{sc.last}”</span>}
            </li>
            {room.transcribe && (
              <li className="ok">
                <b>Live, from the lines</b>
                <span>Captions and chapters (only on your screen); action points said aloud go to the host and the note-taker as cards.</span>
                {!captions && <button className="link sm" onClick={() => setCaptions(true)}>Turn captions on</button>}
              </li>
            )}
            {room.transcribe && (
              <li className={room.aiMinutes ? 'ok' : 'wait'}>
                <b>Minutes and decisions · on the office hub</b>
                <span>{room.aiMinutes ? 'The office language model is ready. It writes the minutes and drafts the decisions when the meeting ends, a minute or two later, and the thread is told.' : 'The office language model is off or not downloaded, so the minutes are written by rules when the meeting ends.'}</span>
              </li>
            )}
          </ol>
          <p className="faint small"><Icon name="lock" size={11} /> Nothing said leaves the office: both models run on its own machines.</p>
        </div>
      )}
    </div>
  );
}

const SHOW_MS = 9000;
const ymd = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export function CaptionsLayer({ room, meDevice }: { room: RoomInfo; meDevice: string }) {
  const captions = useCaptionsOn();
  const writing = useWriting(room, meDevice);
  const active = captions && !!room.transcribe;
  const [lines, setLines] = useState<TranscriptLine[]>([]);
  const [now, setNow] = useState(Date.now());
  const [chapters, setChapters] = useState(false);
  const roomId = room.id;
  const occ = room.occurrenceId;
  // ask the hub for the lines while captions are on; what was said before comes from the transcript
  useEffect(() => {
    if (!active) return;
    let live = true;
    void window.dex.request('room.captions', { roomId, on: true }).catch(() => {});
    if (occ) void window.dex.request('meet.transcript', { occurrenceId: occ }).then((p) => { if (live) setLines((l) => [...p.lines, ...l.filter((x) => !p.lines.some((y) => y.id === x.id))].sort((a, b) => a.at - b.at)); }).catch(() => {});
    const off = window.dex.onHubEvent((name, data) => {
      if (name !== 'room.caption') return;
      const c = data as { roomId: string; line: TranscriptLine };
      setLines((l) => (l.some((x) => x.id === c.line.id) ? l : [...l, c.line].slice(-1500)));
    });
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => { live = false; off(); clearInterval(t); void window.dex.request('room.captions', { roomId, on: false }).catch(() => {}); };
  }, [active, roomId, occ]);
  // the latest line of each person speaking now (written within the last few seconds), newest last
  const recent = useMemo(() => {
    const by = new Map<string, TranscriptLine>();
    for (const l of lines) if (now - l.endAt < SHOW_MS || now - l.at < SHOW_MS) by.set(l.userId, l);
    return [...by.values()].sort((a, b) => a.at - b.at).slice(-2);
  }, [lines, now]);
  // live chapters: the minutes' own topic rules over what has been said so far, every 20 seconds at most
  const stamp = Math.floor(now / 20_000);
  const topics = useMemo(() => {
    if (!chapters || lines.length < 4) return [];
    const m = writeMinutes({ title: room.title ?? 'This meeting', startedAt: room.startedAt, endedAt: Date.now(), lines: lines.map((l) => ({ userId: l.userId, name: l.name, at: l.at, text: l.text })), today: ymd(room.startedAt) });
    return m.topics.map((t) => ({ title: t.title, from: t.from, point: t.points[0]?.text ?? '' }));
  }, [chapters, stamp, lines.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = useRef<HTMLOListElement>(null);
  if (!active) return null;
  return (
    <div className="cc-layer" aria-label="Captions">
      {chapters && (
        <aside className="cc-chapters" aria-label="Chapters so far">
          <span className="cap mono">CHAPTERS SO FAR</span>
          {!topics.length && <p className="faint small">{lines.length ? 'They appear once a few things have been said.' : 'Nothing has been written down yet. They appear once a few things have been said.'}</p>}
          <ol ref={list}>{topics.map((t, i) => <li key={i}><span className="mono faint">{formatTime(t.from)}</span><b translate="no">{t.title}</b>{t.point && <span className="faint small" translate="no">{t.point}</span>}</li>)}</ol>
        </aside>
      )}
      <div className="cc-strip" aria-live="polite">
        {!recent.length && (writing.kind === 'failed' || writing.kind === 'loading' || writing.kind === 'starting' || !lines.length) && (
          <p className={`cc-line cc-status ${writing.kind}`}>{writing.kind === 'writing' || writing.kind === 'other' ? 'Captions are on. Lines appear as people speak.' : writing.detail}</p>
        )}
        {recent.map((l) => (
          <p key={l.id} className="cc-line" style={{ ['--age' as string]: Math.min(1, (now - l.endAt) / SHOW_MS) }}>
            <b translate="no">{l.name}</b> <span translate="no">{l.text}</span>
          </p>
        ))}
      </div>
      <button className={`cc-chapters-btn${chapters ? ' on' : ''}`} aria-pressed={chapters} onClick={() => setChapters(!chapters)} title="The subjects the meeting has moved through so far (only on this PC)">
        <span className="mono">CHAPTERS</span>
      </button>
    </div>
  );
}
