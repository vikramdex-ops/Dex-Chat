// One tooltip for the whole app, drawn in the app's own look instead of the system's.
// It listens once, on the document, so no screen has to change: wherever a `title` is written, the
// pointer resting on it (or the keyboard focus arriving) takes the `title` off for as long as the pointer
// or focus stays, so the system's tooltip never comes up, and shows the same words in the app's tooltip.
// The words stay available to a screen reader meanwhile (as aria-label or aria-description), and the
// `title` is put back when the pointer or focus leaves.
//
// Richer tooltips are asked for with attributes (see `tip()` in ui.tsx):
//   data-tip="Words"            the words (wins over title)
//   data-tip-keys="Ctrl+K"      a shortcut, shown as key caps
//   data-tip-more="Second line" a quieter second line
//   data-tip-side="right"       top (default), bottom, left or right; it still flips when there is no room
//   data-tip-overflow           show the element's own text, only when it is cut off
import { anchorBox, keyCaps, placeTip, repeatsLabel, showDelay, titleRole } from './tooltip-logic.ts';
import type { Point, Side } from './tooltip-logic.ts';

const ANCHORS = '[title], [data-tip], [data-tip-overflow]';
/** A click focuses what it lands on: that focus is not the keyboard's. */
const CLICK_FOCUS = 600;

interface Taken { el: HTMLElement; title: string; label: boolean; described: boolean }
interface Held { el: HTMLElement; by: 'pointer' | 'focus'; taken: Taken[]; dismissed: boolean }

let installs = 0;
let uninstall: (() => void) | null = null;

/** Start the app's tooltip for this window. Safe to call more than once; returns the matching stop. */
export function installTooltips(): () => void {
  if (installs++ === 0) uninstall = start();
  let done = false;
  return () => { if (done) return; done = true; if (--installs === 0) { uninstall?.(); uninstall = null; } };
}

function start(): () => void {
  const tipEl = document.createElement('div');
  tipEl.id = 'dex-tip';
  tipEl.className = 'dex-tip';
  // its words reach a screen reader through the thing it names (aria-label / aria-description), not through this box
  tipEl.setAttribute('aria-hidden', 'true');
  document.body.appendChild(tipEl);

  let held: Held | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let visible = false;
  let lastLeftAt = -1e9;
  let lastDownAt = -1e9;
  let pointer: Point | null = null;
  /** After a click the title is back; the pointer moving again over the same thing takes it off again (quietly). */
  let rearm: HTMLElement | null = null;
  let moving = false;

  const cutOff = (el: HTMLElement): boolean => {
    if (el.scrollWidth > el.clientWidth + 1) return true;
    const inner = el.querySelectorAll<HTMLElement>('*');
    for (let i = 0; i < inner.length && i < 24; i++) if (inner[i].scrollWidth > inner[i].clientWidth + 1 && getComputedStyle(inner[i]).overflowX !== 'visible') return true;
    return false;
  };
  const findAnchor = (from: EventTarget | null): HTMLElement | null => {
    let n = from instanceof Element ? from.closest(ANCHORS) : null;
    // a frame's title names it for a screen reader (the page inside has its own tooltips); SVG has no title attribute
    while (n && (!(n instanceof HTMLElement) || n.tagName === 'IFRAME')) n = n.parentElement?.closest(ANCHORS) ?? null;
    return n as HTMLElement | null;
  };

  /** Take `title` off one element, leaving its words where a screen reader finds them. */
  const take = (el: HTMLElement): Taken | null => {
    const title = el.getAttribute('title');
    if (title === null || el.tagName === 'IFRAME') return null;
    el.removeAttribute('title');
    const t: Taken = { el, title, label: false, described: false };
    if (!title.trim()) return t;
    const role = titleRole({
      ariaLabel: !!el.getAttribute('aria-label')?.trim(), labelledBy: el.hasAttribute('aria-labelledby'),
      text: !el.matches('input, select, textarea') && !!el.textContent?.trim(), altImage: el.matches('img[alt]:not([alt=""])') || !!el.querySelector('img[alt]:not([alt=""])'),
      label: !!(el as HTMLInputElement).labels?.length,
    });
    if (role === 'name') { el.setAttribute('aria-label', title); t.label = true; }
    else if (!el.hasAttribute('aria-describedby') && !el.hasAttribute('aria-description')) { el.setAttribute('aria-description', title); t.described = true; }
    return t;
  };
  const giveBack = (t: Taken): void => {
    // a newer title written meanwhile (the screen drew again) is the one to keep
    if (!t.el.hasAttribute('title')) t.el.setAttribute('title', t.title);
    if (t.label && t.el.getAttribute('aria-label') === t.title) t.el.removeAttribute('aria-label');
    if (t.described && t.el.getAttribute('aria-description') === t.title) t.el.removeAttribute('aria-description');
  };

  /** Fill the tooltip for what is held; false when there is nothing worth showing. */
  const fill = (h: Held): boolean => {
    const el = h.el;
    const own = h.taken.find((t) => t.el === el)?.title;
    let text = (el.dataset.tip ?? own ?? '').trim();
    if (!text && el.hasAttribute('data-tip-overflow') && cutOff(el)) text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    const keys = keyCaps(el.dataset.tipKeys);
    const more = (el.dataset.tipMore ?? '').trim();
    tipEl.textContent = '';
    if (!text) return false;
    if (!keys.length && !more && !el.hasAttribute('data-tip-overflow') && repeatsLabel(text, el.textContent, cutOff(el))) return false;
    const row = document.createElement('span');
    row.className = 'dex-tip-row';
    const words = document.createElement('span');
    words.className = 'dex-tip-text';
    words.textContent = text;
    row.appendChild(words);
    if (keys.length) {
      const k = document.createElement('span');
      k.className = 'dex-tip-keys';
      for (const cap of keys) { const c = document.createElement('kbd'); c.textContent = cap; k.appendChild(c); }
      row.appendChild(k);
    }
    tipEl.appendChild(row);
    if (more) { const m = document.createElement('span'); m.className = 'dex-tip-more'; m.textContent = more; tipEl.appendChild(m); }
    return true;
  };

  const place = (): void => {
    if (!held) return;
    const r = held.el.getBoundingClientRect();
    const want = held.el.dataset.tipSide as Side | undefined;
    const box = anchorBox({ left: r.left, top: r.top, width: r.width, height: r.height }, held.by === 'pointer' ? pointer : null);
    const at = placeTip(box, { width: tipEl.offsetWidth, height: tipEl.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }, want && ['top', 'bottom', 'left', 'right'].includes(want) ? want : 'top');
    tipEl.style.left = `${at.left}px`;
    tipEl.style.top = `${at.top}px`;
    tipEl.dataset.side = at.side;
  };
  const show = (instant: boolean): void => {
    timer = undefined;
    if (!held || held.dismissed || !held.el.isConnected) return;
    if (!fill(held)) return;
    place();
    tipEl.classList.toggle('instant', instant);
    tipEl.classList.add('on');
    visible = true;
    watchMove();
  };
  /** Take the tooltip down. `left`: the pointer or focus moved away (the next one nearby may show at once). */
  const hide = (left = false): void => {
    clearTimeout(timer);
    timer = undefined;
    if (visible && left) lastLeftAt = performance.now();
    visible = false;
    tipEl.classList.remove('on', 'instant');
  };

  // while something is held: a title written again is taken again, and a thing that has gone lets go
  const watcher = new MutationObserver((list) => {
    if (!held) return;
    if (!held.el.isConnected) { hide(); held = null; watcher.disconnect(); watchMove(); return; }
    for (const m of list) {
      if (m.type !== 'attributes' || !(m.target instanceof HTMLElement) || !m.target.hasAttribute('title')) continue;
      const t = held.taken.find((x) => x.el === m.target);
      if (!t && !m.target.contains(held.el)) continue;
      if (t) { giveBack(t); held.taken.splice(held.taken.indexOf(t), 1); }
      const again = take(m.target);
      if (again) held.taken.push(again);
      if (visible && m.target === held.el) { if (fill(held)) place(); else hide(); }
    }
  });

  const release = (left = false): void => {
    hide(left);
    watcher.disconnect();
    if (held) for (const t of held.taken) giveBack(t);
    held = null;
    watchMove();
  };
  const hold = (el: HTMLElement, by: Held['by'], quiet = false): void => {
    if (held?.el === el) return;
    const wasVisible = visible;
    release(true);
    rearm = null;
    const taken: Taken[] = [];
    for (let n: HTMLElement | null = el; n && n !== document.documentElement; n = n.parentElement) { const t = take(n); if (t) taken.push(t); }
    held = { el, by, taken, dismissed: quiet };
    watcher.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });
    if (!quiet) {
      const wait = showDelay(performance.now(), wasVisible, lastLeftAt);
      if (wait === 0) show(true); else timer = setTimeout(() => show(false), wait);
    }
    watchMove();
  };

  const onMove = (e: PointerEvent): void => {
    pointer = { x: e.clientX, y: e.clientY };
    if (rearm) {
      const el = rearm;
      if (e.pointerType === 'mouse' && el.isConnected && e.target instanceof Node && el.contains(e.target)) hold(el, 'pointer', true);
      rearm = null;
      watchMove();
    }
  };
  /** The pointer is followed only while a tooltip is waiting to show (to place it) or a title waits to be taken again. */
  function watchMove(): void {
    const need = !!rearm || (!!held && held.by === 'pointer' && !visible && !held.dismissed);
    if (need === moving) return;
    moving = need;
    if (need) document.addEventListener('pointermove', onMove, true); else document.removeEventListener('pointermove', onMove, true);
  }

  const onOver = (e: PointerEvent): void => {
    // touch and pen: a long press is the system's, and there is no hovering
    if (e.pointerType !== 'mouse') return;
    pointer = { x: e.clientX, y: e.clientY };
    const a = findAnchor(e.target);
    if (a) { if (a !== held?.el) hold(a, 'pointer'); return; }
    if (held?.by === 'pointer') release(true);
    if (rearm) { rearm = null; watchMove(); }
  };
  const onOut = (e: PointerEvent): void => {
    // out of the window altogether
    if (!e.relatedTarget && held?.by === 'pointer') release(true);
  };
  const onDown = (e: PointerEvent): void => {
    lastDownAt = performance.now();
    if (!held) return;
    const el = held.el;
    const under = held.by === 'pointer' && e.pointerType === 'mouse' && e.target instanceof Node && el.contains(e.target);
    release();
    if (under) { rearm = el; watchMove(); }
  };
  const onKey = (e: KeyboardEvent): void => {
    if (['Shift', 'Control', 'Alt', 'Meta', 'Tab'].includes(e.key)) return;
    if (held) { held.dismissed = true; hide(); watchMove(); }
  };
  const onFocusIn = (e: FocusEvent): void => {
    if (performance.now() - lastDownAt < CLICK_FOCUS) return;
    const t = e.target;
    if (!(t instanceof HTMLElement) || !t.matches(':focus-visible')) return;
    const a = findAnchor(t);
    if (a) hold(a, 'focus');
  };
  const onFocusOut = (): void => { if (held?.by === 'focus') release(true); };
  const dismiss = (): void => { if (held && (visible || timer !== undefined)) { held.dismissed = true; hide(); watchMove(); } };
  // only a scroll that carries the named thing along: a list that moves elsewhere in the window is no reason to go
  const onScroll = (e: Event): void => { if (held && e.target instanceof Node && e.target.contains(held.el)) dismiss(); };

  const doc: Array<[string, EventListener]> = [
    ['pointerover', onOver as EventListener], ['pointerout', onOut as EventListener], ['pointerdown', onDown as EventListener],
    ['keydown', onKey as EventListener], ['focusin', onFocusIn as EventListener], ['focusout', onFocusOut as EventListener],
    ['dragstart', dismiss],
  ];
  for (const [name, f] of doc) document.addEventListener(name, f, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('blur', dismiss);
  window.addEventListener('resize', dismiss);

  return () => {
    release();
    rearm = null;
    watchMove();
    for (const [name, f] of doc) document.removeEventListener(name, f, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('blur', dismiss);
    window.removeEventListener('resize', dismiss);
    tipEl.remove();
  };
}
