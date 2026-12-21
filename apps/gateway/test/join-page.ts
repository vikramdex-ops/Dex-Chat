// The /join page as a browser runs it: what is shown for the code in its #fragment, and where it leads.
import vm from 'node:vm';

export interface Joined { raw: string; shown: string; to: string | null; open: string | null }

export function runJoin(raw: string, hash: string): Joined {
  // the page's blocks (each a <section id=… hidden>), and only the few things its script uses
  const blocks = new Map([...raw.matchAll(/<section id="([a-z]+)" hidden>([\s\S]*?)<\/section>/g)].map((m) => [m[1], { hidden: true, html: m[2] }]));
  const els = new Map<string, Record<string, unknown>>();
  const el = (id: string) => blocks.get(id) ?? (els.has(id) ? els : els.set(id, {})).get(id);
  let to: string | null = null;
  const location = { hash, replace: (u: string) => { to = u; } };
  vm.runInNewContext(raw.match(/<script>([\s\S]*?)<\/script>/)![1], { document: { getElementById: el }, location, atob, navigator: {}, encodeURIComponent, JSON });
  const shown = [...blocks.values()].filter((b) => !b.hidden).map((b) => b.html).join('\n');
  return { raw, shown, to, open: (els.get('open')?.href as string | undefined) ?? null };
}
