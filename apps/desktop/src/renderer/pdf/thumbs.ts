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
/** Longer side of the first page drawn for the viewer to open on, when a card is about to be opened. */
const FIRST_PX = 1600;
/** About 250 KB each as JPEG, not decoded until a viewer shows one: some 6 MB at most. */
const FIRST_KEPT = 24;

/** A PDF's first page as the viewer needs it to open at once: a picture, the page's size in points and the number of pages. */
export interface FirstPage { url: string; size: { w: number; h: number }; count: number }
/** What every drawn card leaves behind (a few numbers), and the large pictures of the cards last pointed at. */
const metas = new Map<string, { size: { w: number; h: number }; count: number }>();
const larges = new Map<string, string>();
const preparing = new Set<string>();
const open = new Map<string, number>();
/** The first page of a file whose card has been drawn: large if the card was pointed at in time, the card's own small picture otherwise. */
export function firstPage(id: string): FirstPage | null {
  const m = metas.get(id);
  const url = larges.get(id) ?? urls.get(id);
  return m && url ? { url, ...m } : null;
}
/** While a viewer shows a file's first page, its picture is not let go. Returns the release. */
export function holdFirst(id: string): () => void {
  open.set(id, (open.get(id) ?? 0) + 1);
  return () => { const n = (open.get(id) ?? 1) - 1; if (n > 0) open.set(id, n); else open.delete(id); };
}
/** Draw a file's first page large, now: its card is about to be opened. */
export function prepareFirst(f: Pick<FileInfo, 'id' | 'name' | 'size'>): void {
  if (!f.id || f.size > MAX_BYTES || larges.has(f.id) || preparing.has(f.id) || !metas.has(f.id)) return;
  preparing.add(f.id);
  void draw(f, FIRST_PX, 0.9).then((url) => {
    if (!url) return;
    larges.set(f.id, url);
    for (const [old, was] of larges) {
      if (larges.size <= FIRST_KEPT) break;
      if (old === f.id || open.has(old)) continue;
      larges.delete(old);
      URL.revokeObjectURL(was);
    }
  }).catch(() => {}).finally(() => preparing.delete(f.id));
}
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

async function draw(f: Pick<FileInfo, 'id' | 'name'>, longSide = 0, quality = 0.84): Promise<string | null> {
  const { doc } = await openPdf(await fileBlob(f), async () => null);
  try {
    const page = await doc.getPage(1);
    const vp1 = page.getViewport({ scale: 1 });
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    // the card's tile: fitted, the top of the page first (a title block is at the bottom right, but the drawing is recognisable whole)
    const scale = longSide ? longSide / Math.max(vp1.width, vp1.height) : Math.min((WIDTH * dpr) / vp1.width, (HEIGHT * dpr) / vp1.height) * 1.5;
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    await page.render({ canvas, viewport: vp, background: '#ffffff' }).promise;
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality));
    canvas.width = 0;
    canvas.height = 0;
    metas.set(f.id, { size: { w: vp1.width, h: vp1.height }, count: doc.numPages });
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
            metas.delete(old);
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
