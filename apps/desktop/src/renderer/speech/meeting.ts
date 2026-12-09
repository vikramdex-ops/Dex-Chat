// A meeting written down as it is held. When the Room says so (room.transcribe: the office allows
// it and it is a meeting), this PC writes down its own person's microphone, so every line has an
// exact speaker. Whoever has no desktop app to do that (browser guests, phones) is written down by
// one desktop in the Room, the scribe: of the devices that write, the one with the lowest device
// id, so exactly one does it and another takes over when it leaves. Lines go to the hub in small
// batches; the hub keeps them for the recap and the minutes.
import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { HeardLine, PublicUser } from '@dex/core';
import { setSttReady, useCall } from '../rooms/engine.ts';
import { speechAvailable, tapVoice, transcribe, useSpeechState, vocabulary } from './engine.ts';
import type { Tap } from './engine.ts';
import type { Stretch } from './segment.ts';
import { voicesToWrite } from './meeting-voices.ts';

const FLUSH_MS = 1500;

// What this PC's scribe is doing now, for the stage (meet/Captions.tsx): stretches being written, lines written, the last one.
let scribe = { busy: 0, lines: 0, last: '' };
const scribeSubs = new Set<() => void>();
const setScribe = (patch: Partial<typeof scribe>) => { scribe = { ...scribe, ...patch }; for (const f of scribeSubs) f(); };
export const useScribe = () => useSyncExternalStore((f) => { scribeSubs.add(f); return () => scribeSubs.delete(f); }, () => scribe);

export function useMeetingTranscript(meDevice: string, users: Map<string, PublicUser>): void {
  const room = useCall((s) => s.room);
  const local = useCall((s) => s.local);
  const peers = useCall((s) => s.peers);
  const on = !!room?.transcribe && speechAvailable();
  const taps = useRef(new Map<string, { tap: Tap; track: MediaStreamTrack }>());
  const queue = useRef<HeardLine[]>([]);
  const roomId = useRef<string | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const usersRef = useRef(users);
  usersRef.current = users;

  // load the model when a Room that is written down opens, and again if it failed or was unloaded
  // (every 20 seconds: the stage says what is wrong meanwhile, Captions.tsx); say so to the Room once it is ready
  const speech = useSpeechState();
  const ready = on && !!speech?.ready;
  const busy = !!speech?.loading || !!speech?.downloading;
  useEffect(() => {
    if (!on || ready || busy) return;
    const load = () => void window.dex.speech!.ensure().catch(() => { /* its state carries the reason; the scribe covers this PC's person */ });
    if (!speech?.error) load();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, [on, ready, busy, speech?.error]);
  useEffect(() => { setSttReady(ready); return () => setSttReady(false); }, [ready]);

  // send what was heard
  useEffect(() => {
    if (!on || !room) return;
    roomId.current = room.id;
    setScribe({ busy: 0, lines: 0, last: '' });
    const flush = () => {
      const lines = queue.current.splice(0, 40);
      if (lines.length && roomId.current) void window.dex.request('room.heard', { roomId: roomId.current, lines }).catch(() => { queue.current.unshift(...lines.slice(0, 200)); });
    };
    const t = setInterval(flush, FLUSH_MS);
    return () => { clearInterval(t); flush(); };
  }, [on, room?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // follow the voices this PC writes down
  const sttFlag = useCall((s) => s.room?.participants.find((p) => p.deviceId === meDevice)?.stt ?? false);
  useEffect(() => {
    const want = new Map<string, MediaStreamTrack>();
    if (on && room && ready) {
      for (const dev of voicesToWrite(room, meDevice, sttFlag)) {
        const track = dev === meDevice ? local?.getAudioTracks()[0] : peers.get(dev)?.streams.flatMap((s) => s.getAudioTracks())[0];
        if (track && track.readyState === 'live') want.set(dev, track);
      }
    }
    for (const [dev, t] of taps.current) if (want.get(dev) !== t.track) { t.tap.stop(); taps.current.delete(dev); }
    for (const [dev, track] of want) {
      if (taps.current.has(dev)) continue;
      const placeholder = { tap: { stop() { /* starting */ } }, track };
      taps.current.set(dev, placeholder);
      void tapVoice(track, (s) => heard(dev, s)).then((tap) => {
        if (taps.current.get(dev) === placeholder) taps.current.set(dev, { tap, track }); else tap.stop();
      }).catch(() => { if (taps.current.get(dev) === placeholder) taps.current.delete(dev); });
    }
  }, [on, ready, room, local, peers, meDevice, sttFlag]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => { for (const t of taps.current.values()) t.tap.stop(); taps.current.clear(); }, []);

  function heard(dev: string, s: Stretch): void {
    // one stretch at a time, in order: the model's process writes them one by one anyway
    chain.current = chain.current.then(async () => {
      const names = [...usersRef.current.values()].filter((u) => u.role !== 'bot').map((u) => u.displayName);
      setScribe({ busy: scribe.busy + 1 });
      const text = await transcribe(s, await vocabulary(names), true).catch(() => '');
      if (text) queue.current.push({ ...(dev === meDevice ? {} : { deviceId: dev }), at: s.at, endAt: s.endAt, text });
      setScribe({ busy: Math.max(0, scribe.busy - 1), ...(text ? { lines: scribe.lines + 1, last: text } : {}) });
    });
  }
}
