// The models on an office PC instead of the hub's own (Control room > Policies > Rooms): the hub
// asks its questions over the connection that PC's app already holds, and the app runs the engine
// (core/llm.ts). No port is opened. A meeting's words go only to the PC an administrator chose while
// sitting at it, only over the office network (never through the internet gateway), and only that
// PC's answers are taken. When it is off, the minutes are the rules' own.
import crypto from 'node:crypto';
import type { EngineStatus, ModelPcOrder } from '@dex/core';
import type { RemoteEngine } from './llm.ts';

export interface ModelPcDeps {
  /** The chosen PC, or null: the hub runs the models itself. */
  chosen(): { deviceId: string; name: string } | null;
  /** Connected now, from inside the office. */
  inOffice(deviceId: string): boolean;
  model(): string | undefined;
  send(deviceId: string, name: 'ai.pc.order' | 'ai.pc.ask' | 'ai.pc.cancel', data: unknown): void;
  changed(): void;
  /** How long a question waits for a PC that dropped off (a restart, a network blip). */
  graceMs?: number;
}

export class ModelPc implements RemoteEngine {
  private readonly d: ModelPcDeps;
  /** The chosen PC once its app has reported in on this connection: nothing is asked of it before. */
  private here: string | null = null;
  private last: { deviceId: string; status: EngineStatus } | null = null;
  private waiting = new Map<string, { deviceId: string; done(r: { status: number; text: string }): void; fail(e: Error): void }>();
  private grace: ReturnType<typeof setTimeout> | null = null;

  constructor(d: ModelPcDeps) { this.d = d; }

  get pc(): { deviceId: string; name: string; online: boolean } | null {
    const c = this.d.chosen();
    return c && { ...c, online: this.here === c.deviceId && this.d.inOffice(c.deviceId) };
  }

  status(): EngineStatus {
    const pc = this.pc, known = this.last && this.last.deviceId === pc?.deviceId ? this.last.status : null;
    const off = { engine: false, model: this.d.model() ?? '', ready: false, downloading: null, running: false, queued: 0, error: null, dir: '', moving: null };
    if (!pc?.online) return { ...(known ?? off), ready: false, running: false, downloading: null, moving: null, error: `${pc?.name ?? 'The model PC'} is not connected from the office: the rules write the minutes until it is.` };
    return known ?? off;
  }

  post(path: string, body: unknown, signal?: AbortSignal): Promise<{ status: number; text: string }> {
    const pc = this.pc;
    if (!pc?.online) return Promise.reject(new Error(`${pc?.name ?? 'The model PC'} is not connected from the office.`));
    if (signal?.aborted) return Promise.reject(new Error('The language model took too long and was stopped.'));
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const stop = () => { this.d.send(pc.deviceId, 'ai.pc.cancel', { id }); end(() => reject(new Error('The language model took too long and was stopped.'))); };
      const end = (then: () => void) => { this.waiting.delete(id); signal?.removeEventListener('abort', stop); then(); };
      this.waiting.set(id, { deviceId: pc.deviceId, done: (r) => end(() => resolve(r)), fail: (e) => end(() => reject(e)) });
      signal?.addEventListener('abort', stop, { once: true });
      this.d.send(pc.deviceId, 'ai.pc.ask', { id, path, body });
    });
  }

  download(): void { this.order({ download: true }); }
  folder(dir: string): void { this.order({ folder: dir }); }

  /** Another PC was chosen, or none, or another model: whoever ran them before is told, and its questions end. */
  chose(before: string | null): void {
    const now = this.d.chosen()?.deviceId ?? null;
    if (before !== now) this.here = null;
    if (before && before !== now) { this.last = null; this.d.send(before, 'ai.pc.order', { on: false }); this.failAll('Another PC runs the models now.'); }
    this.order({});
  }

  /** An app came (back) or its engine changed. Questions it no longer knows were lost with a restart. */
  state(deviceId: string, status: EngineStatus | null, working?: string[]): ModelPcOrder {
    if (deviceId !== this.d.chosen()?.deviceId || !this.d.inOffice(deviceId)) return { on: false };
    if (this.grace) { clearTimeout(this.grace); this.grace = null; }
    if (!working && this.here !== deviceId) return { on: true, model: this.d.model() };
    if (working) for (const [id, w] of this.waiting) if (w.deviceId === deviceId && !working.includes(id)) w.fail(new Error('Dexterity Connect on the model PC was restarted.'));
    this.here = deviceId;
    if (status) this.last = { deviceId, status };
    this.d.changed();
    return { on: true, model: this.d.model() };
  }

  answer(deviceId: string, a: { id: string; status: number; text: string; error?: string }): void {
    const w = this.waiting.get(a.id);
    if (!w || w.deviceId !== deviceId) return;
    if (a.error) w.fail(new Error(a.error)); else w.done({ status: a.status, text: a.text });
  }

  /** That PC's connection went away: its questions wait a little for it to come back. */
  gone(deviceId: string): void {
    if (deviceId !== this.d.chosen()?.deviceId) return;
    this.here = null;
    this.d.changed();
    if (this.grace || !this.waiting.size) return;
    this.grace = setTimeout(() => { this.grace = null; this.failAll('The model PC went away.'); }, this.d.graceMs ?? 2 * 60_000);
    this.grace.unref?.();
  }

  stop(): void { if (this.grace) clearTimeout(this.grace); this.grace = null; this.failAll('The hub is stopping.'); }

  private failAll(why: string): void { for (const w of [...this.waiting.values()]) w.fail(new Error(why)); }
  private order(o: Omit<ModelPcOrder, 'on'>): void { const c = this.d.chosen(); if (c) this.d.send(c.deviceId, 'ai.pc.order', { on: true, model: this.d.model(), ...o }); }
}
