// The status bar and navigation bar take the colours of what is under them on the page (the top
// bar, the lens bar; dark in the dark theme and on a meeting's stage), with icons that can be read
// on them. Older WebViews are drawn between the bars (the window's background shows there); newer
// ones are drawn under them, where only the icons' light or dark matters.

type Rgb = [number, number, number];

function parse(c: string): Rgb | null {
  const m = c.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/);
  if (!m || (m[4] !== undefined && Number(m[4]) < 0.5)) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** The first solid background at a point of the screen (the element there, then its parents). */
function colourAt(x: number, y: number): Rgb | null {
  for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) {
    const c = parse(getComputedStyle(el).backgroundColor);
    if (c) return c;
  }
  return parse(getComputedStyle(document.documentElement).backgroundColor);
}

const hex = (c: Rgb) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
/** Light icons on a dark colour (relative luminance below the middle). */
const dark = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] < 140;

export function syncSystemBars(set: (o: { top: string; bottom: string; darkTop: boolean; darkBottom: boolean }) => Promise<void>): void {
  let last = '';
  let timer: ReturnType<typeof setTimeout> | null = null;
  const update = () => {
    timer = null;
    if (document.hidden) return;
    const top = colourAt(innerWidth / 2, 1);
    const bottom = colourAt(innerWidth / 2, innerHeight - 1) ?? top;
    if (!top || !bottom) return;
    const o = { top: hex(top), bottom: hex(bottom), darkTop: dark(top), darkBottom: dark(bottom) };
    const key = JSON.stringify(o);
    if (key === last) return;
    last = key;
    void set(o).catch(() => { last = ''; });
  };
  const soon = () => { if (!timer) timer = setTimeout(update, 120); };
  // the theme (Preferences, or the phone's own light/dark), a screen coming and going, a meeting's stage
  new MutationObserver(soon).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', soon);
  document.addEventListener('visibilitychange', soon);
  addEventListener('resize', soon);
  document.addEventListener('click', () => setTimeout(soon, 350), true);
  setInterval(soon, 2500);
  soon();
}
