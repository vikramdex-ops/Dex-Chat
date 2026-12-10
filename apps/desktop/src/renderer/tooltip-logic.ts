// The app's tooltip, the part with no screen in it: where it goes, when it shows and what it says.
// tooltip.ts does the listening and the drawing.

export interface Box { left: number; top: number; width: number; height: number }
export interface Size { width: number; height: number }
export interface Point { x: number; y: number }
export type Side = 'top' | 'bottom' | 'left' | 'right';

/** How long the pointer rests (or the keyboard focus stays) before the tooltip shows. */
export const SHOW_DELAY = 450;
/** After one tooltip goes, the next one within this time shows at once (moving along a toolbar). */
export const WARM_FOR = 400;
/** Between the tooltip and what it names. */
export const GAP = 8;
/** Kept clear at the window's edges. */
export const MARGIN = 8;
/** Something wider or taller than this gets its tooltip by the pointer, not at its middle. */
export const WIDE = 320;
export const TALL = 96;

const OPPOSITE: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
const TURNED: Record<Side, Side[]> = { top: ['right', 'left'], bottom: ['right', 'left'], left: ['bottom', 'top'], right: ['bottom', 'top'] };

/** The delay before showing: none while another tooltip is up or has just gone. */
export function showDelay(now: number, visible: boolean, lastLeftAt: number): number {
  return visible || now - lastLeftAt < WARM_FOR ? 0 : SHOW_DELAY;
}

/**
 * What the tooltip is placed against: the thing itself, or, for a long row or a large card under the
 * pointer, a small box at the pointer (so the tooltip is near where the person is looking).
 */
export function anchorBox(rect: Box, pointer?: Point | null): Box {
  if (!pointer) return rect;
  const box = { ...rect };
  if (rect.width > WIDE) { box.left = Math.max(rect.left, Math.min(pointer.x - 12, rect.left + rect.width - 24)); box.width = 24; }
  if (rect.height > TALL) { box.top = Math.max(rect.top, Math.min(pointer.y - 12, rect.top + rect.height - 24)); box.height = 24; }
  return box;
}

const room = (side: Side, a: Box, view: Size): number =>
  side === 'top' ? a.top : side === 'bottom' ? view.height - (a.top + a.height) : side === 'left' ? a.left : view.width - (a.left + a.width);

/**
 * Where the tooltip goes: on the wanted side when it fits, else the opposite side, else beside; always
 * wholly inside the window (pushed along the edge it would cross).
 */
export function placeTip(anchor: Box, tip: Size, view: Size, want: Side = 'top'): { left: number; top: number; side: Side } {
  const order: Side[] = [want, OPPOSITE[want], ...TURNED[want]];
  const fits = (s: Side) => room(s, anchor, view) >= (s === 'top' || s === 'bottom' ? tip.height : tip.width) + GAP + MARGIN;
  const side = order.find(fits) ?? [...order].sort((a, b) => room(b, anchor, view) - room(a, anchor, view))[0];
  let left: number;
  let top: number;
  if (side === 'top' || side === 'bottom') {
    left = anchor.left + anchor.width / 2 - tip.width / 2;
    top = side === 'top' ? anchor.top - GAP - tip.height : anchor.top + anchor.height + GAP;
  } else {
    top = anchor.top + anchor.height / 2 - tip.height / 2;
    left = side === 'left' ? anchor.left - GAP - tip.width : anchor.left + anchor.width + GAP;
  }
  left = Math.max(MARGIN, Math.min(left, view.width - tip.width - MARGIN));
  top = Math.max(MARGIN, Math.min(top, view.height - tip.height - MARGIN));
  return { left: Math.round(left), top: Math.round(top), side };
}

/** Text as a person compares it: spacing, capitals and a trailing ellipsis do not count. */
export const plain = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim().replace(/(…|\.\.\.)$/, '').trim().toLowerCase();

/** A tooltip that only repeats what is already readable is not shown; one for a cut-off label is. */
export function repeatsLabel(tip: string, visibleText: string | null | undefined, cutOff: boolean): boolean {
  return !cutOff && plain(tip) !== '' && plain(tip) === plain(visibleText);
}

/** "Ctrl+Shift+K" as its keys, one cap each ("Ctrl++" ends in the plus key). */
export function keyCaps(keys: string | null | undefined): string[] {
  const s = (keys ?? '').trim();
  if (!s) return [];
  return s.split(/\s*\+\s*(?=.)/).map((k) => k.trim()).filter(Boolean);
}

/**
 * While the app's tooltip stands in for `title`, a screen reader must lose nothing. `title` was either
 * the thing's only name (an icon button) or an extra description beside a name it already had.
 */
export function titleRole(has: { ariaLabel: boolean; labelledBy: boolean; text: boolean; altImage: boolean; label: boolean }): 'name' | 'description' {
  return has.ariaLabel || has.labelledBy || has.text || has.altImage || has.label ? 'description' : 'name';
}
