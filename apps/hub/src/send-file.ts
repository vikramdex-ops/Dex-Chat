// The one way the hub sends a file over HTTP: builds, speech models, shared files. Nothing that
// can go wrong with it (the path is a folder, the file goes missing, the disk fails half-way, the
// client hangs up) may reach the process: a stream error nobody handles stops the whole hub.
import fsp from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';

interface SendOptions {
  headers: Record<string, string | number>;
  log?: (level: 'warn', msg: string, extra?: Record<string, unknown>) => void;
}

/** Send `file`, or the range asked for; 404 unless it is an ordinary file. Never rejects; resolves when the file is closed. */
export async function sendFile(req: IncomingMessage, res: ServerResponse, file: string, opts: SendOptions): Promise<void> {
  let fh: fsp.FileHandle | null = null;
  try {
    // asked before it is opened: opening a Windows device name (NUL, COM1) is not reading a file
    if ((await fsp.stat(file)).isFile()) fh = await fsp.open(file, 'r');
    if (!fh) { refuse(res, 404, 'not found'); return; }
    const size = (await fh.stat()).size;
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    const headers = { ...opts.headers, 'accept-ranges': 'bytes' };
    if (range && (start >= size || start > end)) {
      res.writeHead(416, { 'content-range': `bytes */${size}` });
      res.end();
      return;
    }
    if (range) res.writeHead(206, { ...headers, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${size}` });
    else res.writeHead(200, { ...headers, 'content-length': size });
    if (req.method === 'HEAD' || !size) { res.end(); return; }
    // on an error either side, pipeline closes both: the client sees a file cut short, not a whole one
    await pipeline(fh.createReadStream({ start, end }), res);
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') { refuse(res, 404, 'not found'); return; }
    // the client hung up: nothing to say and no one to say it to
    if (e.code !== 'ERR_STREAM_PREMATURE_CLOSE' && e.code !== 'ECONNRESET') opts.log?.('warn', 'a file could not be sent', { error: e.message });
    refuse(res, 500, 'the file could not be read');
  } finally {
    await fh?.close().catch(() => { /* the stream closed it */ });
  }
}

function refuse(res: ServerResponse, code: number, error: string): void {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify({ error }));
}
