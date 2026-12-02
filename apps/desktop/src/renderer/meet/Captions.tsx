// Captions and live chapters, for the person who turns them on (Hex's Labs, in each person's own
// app): the meeting's lines as the PCs write them, at the foot of the stage, and the subjects it
// has moved through so far, from the same topic rules as the minutes. Nobody else sees a change;
// it is remembered on this PC and starts off.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { writeMinutes } from '@dex/core';
import type { RoomInfo, TranscriptLine } from '@dex/core';
import { formatTime } from '../time.ts';
import './captions.css';

const KEY = 'dex.captions';
const subs = new Set<() => void>();
const read = (): boolean => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
let on = read();
export function setCaptions(v: boolean): void { on = v; try { localStorage.setItem(KEY, v ? '1' : '0'); } catch { /* this session only */ } for (const f of subs) f(); }
export const useCaptionsOn = (): boolean => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => on);

const SHOW_MS = 9000;
const ymd = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export function CaptionsLayer({ room }: { room: RoomInfo }) {
  const captions = useCaptionsOn();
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
          {!topics.length && <p className="faint small">They appear once a few things have been said.</p>}
          <ol ref={list}>{topics.map((t, i) => <li key={i}><span className="mono faint">{formatTime(t.from)}</span><b translate="no">{t.title}</b>{t.point && <span className="faint small" translate="no">{t.point}</span>}</li>)}</ol>
        </aside>
      )}
      <div className="cc-strip" aria-live="polite">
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
