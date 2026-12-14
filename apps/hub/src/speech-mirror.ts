// The speech models the hub holds for the office's PCs. Indic Transcribe Flex is 1.2 GB and its
// source is behind a sign-in, so each PC takes it from here over the office network instead of
// from the internet: one copy in <data>/speech-models/<model>/, served with a list of its files
// (sizes and SHA-512) that each PC checks its download against. A model that is not here is
// simply not offered (404); nothing is fetched from outside by this module.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendFile } from './send-file.ts';

const ROUTE = /^\/speech-models\/([a-z0-9-]{1,40})\/([\w.\-]{1,80})$/;
/** What a model folder may hold for the PCs: the graphs, the word list, and the licence texts. */
const SERVED = /^(?:[\w-]+\.onnx|vocab\.json|LICENSE(?:\.md)?|NOTICE\.md)$/;

interface Listed { file: string; size: number; sha512: string }
interface Kept { files: Listed[]; stamp: string }

export class SpeechMirror {
  private readonly dir: string;
  private readonly log: (level: 'info' | 'warn', msg: string, extra?: Record<string, unknown>) => void;
  private readonly lists = new Map<string, Promise<Kept | null>>();

  constructor(opts: { dir: string; log?: SpeechMirror['log'] }) {
    this.dir = opts.dir;
    this.log = opts.log ?? (() => {});
  }

  /** The files of one model with their checksums; worked out once and kept until a file changes. */
  private list(id: string): Promise<Kept | null> {
    const folder = path.join(this.dir, id);
    let names: string[];
    try { names = fs.readdirSync(folder).filter((f) => SERVED.test(f)).sort(); } catch { return Promise.resolve(null); }
    if (!names.length) return Promise.resolve(null);
    const stamp = names.map((f) => { const s = fs.statSync(path.join(folder, f)); return `${f}:${s.size}:${s.mtimeMs}`; }).join('|');
    const had = this.lists.get(id);
    const fresh = (async () => {
      const kept = await had?.catch(() => null);
      if (kept?.stamp === stamp) return kept;
      const files: Listed[] = [];
      for (const f of names) {
        const hash = crypto.createHash('sha512');
        for await (const chunk of fs.createReadStream(path.join(folder, f))) hash.update(chunk as Buffer);
        files.push({ file: f, size: fs.statSync(path.join(folder, f)).size, sha512: hash.digest('base64') });
      }
      this.log('info', 'speech model listed for the office', { model: id, files: files.length, bytes: files.reduce((a, x) => a + x.size, 0) });
      return { files, stamp };
    })();
    this.lists.set(id, fresh);
    return fresh;
  }

  /** Handles /speech-models/* requests. Returns false when the URL is not one of them. */
  handle(req: IncomingMessage, res: ServerResponse): boolean {
    const url = (req.url ?? '').split('?')[0];
    if (!url.startsWith('/speech-models/')) return false;
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') { send(405, { error: 'method not allowed' }); return true; }
    const m = ROUTE.exec(url);
    if (!m) { send(404, { error: 'not found' }); return true; }
    const [, id, name] = m;
    if (name === 'manifest.json') {
      this.list(id).then((kept) => (kept ? send(200, { model: id, files: kept.files }) : send(404, { error: 'this hub does not hold that model' })))
        .catch((err) => { this.log('warn', 'speech model not listed', { model: id, error: (err as Error).message }); send(500, { error: 'the model could not be read' }); });
      return true;
    }
    if (!SERVED.test(name)) { send(404, { error: 'not found' }); return true; }
    void sendFile(req, res, path.join(this.dir, id, name), { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' }, log: this.log });
    return true;
  }
}
