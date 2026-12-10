// First-page thumbnails for PDFs in messages. A chip asks once it is on screen; thumbnails are
// drawn one at a time when the window is idle (PDF.js is loaded for the first one, not at
// start-up), and kept as small JPEGs for the rest of the session. Files that are very large,
// protected or broken keep the plain PDF tile.
import type { FileInfo } from '@dex/core';
import { fileBlob } from './source.ts';
import { openPdf } from './pdfjs.ts';

const MAX_BYTES = 40 * 1024 * 1024;
const KEEP = 240;
const WIDTH = 56;
const HEIGHT = 72;
/** Longer side of the first page kept for the viewer: what it shows the instant the file is opened. */
const FIRST_PX = 1600;
/** About 250 KB each as JPEG, not decoded until a viewer shows one: some 6 MB at most. */
const FIRST_KEPT = 24;

/** A PDF's first page as the viewer needs it to open at once: a picture, the page's size in points and the number of pages. */
export interface FirstPage { url: string; size: { w: number; h: number }; count: number }
const firsts = new Map<string, FirstPage>();
export const firstPage = (id: string): FirstPage | null => firsts.get(id) ?? null;
const cache = new Map<string, Promise<string | null>>();
const urls = new Map<string, string>();
const queue: Array<() => Promise<void>> = [];
let running = false;

const idle = () => new Promise<void>((res) => { if (typeof requestIdleCallback === 'function') requestIdleCallback(() => res(), { timeout: 2500 }); else setTimeout(res, 200); });

async function pump(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      await idle();
      await queue.shift()!().catch(() => {});
    }
  } finally { running = false; }
}

async function draw(f: Pick<FileInfo, 'id' | 'name'>): Promise<string | null> {
  const { doc } = await openPdf(await fileBlob(f), async () => null);
  try {
    const page = await doc.getPage(1);
    const vp1 = page.getViewport({ scale: 1 });
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    // one drawing, big enough for the viewer to open on; the card's own small picture is cut from it
    const vp = page.getViewport({ scale: FIRST_PX / Math.max(vp1.width, vp1.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    await page.render({ canvas, viewport: vp, background: '#ffffff' }).promise;
    // fit the chip's tile (a title block is at the bottom right, but the drawing is recognisable whole)
    const k = Math.min(1, Math.min((WIDTH * dpr) / vp1.width, (HEIGHT * dpr) / vp1.height) * 1.5 * (Math.max(vp1.width, vp1.height) / FIRST_PX));
    const small = document.createElement('canvas');
    small.width = Math.max(1, Math.round(canvas.width * k));
    small.height = Math.max(1, Math.round(canvas.height * k));
    const ctx = small.getContext('2d');
    if (ctx) { ctx.imageSmoothingQuality = 'high'; ctx.drawImage(canvas, 0, 0, small.width, small.height); }
    const jpeg = (c: HTMLCanvasElement, q: number) => new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', q));
    const [big, blob] = await Promise.all([jpeg(canvas, 0.9), ctx ? jpeg(small, 0.84) : null]);
    canvas.width = 0;
    canvas.height = 0;
    small.width = 0;
    small.height = 0;
    if (big) {
      firsts.set(f.id, { url: URL.createObjectURL(big), size: { w: vp1.width, h: vp1.height }, count: doc.numPages });
      if (firsts.size > FIRST_KEPT) { const [old, was] = firsts.entries().next().value!; firsts.delete(old); URL.revokeObjectURL(was.url); }
    }
    return blob ? URL.createObjectURL(blob) : null;
  } finally {
    void doc.loadingTask.destroy().catch(() => {});
  }
}

/** The first page of a PDF as an image URL, or null when there is none to show. */
export function chipThumbnail(f: Pick<FileInfo, 'id' | 'name' | 'size'>): Promise<string | null> {
  if (!f.id || f.size > MAX_BYTES) return Promise.resolve(null);
  const have = cache.get(f.id);
  if (have) return have;
  const p = new Promise<string | null>((resolve) => {
    queue.push(async () => {
      try {
        const url = await draw(f);
        if (url) {
          urls.set(f.id, url);
          if (urls.size > KEEP) {
            const [old, oldUrl] = urls.entries().next().value!;
            urls.delete(old);
            cache.delete(old);
            URL.revokeObjectURL(oldUrl);
          }
        }
        resolve(url);
      } catch { resolve(null); }
    });
    void pump();
  });
  cache.set(f.id, p);
  return p;
}
