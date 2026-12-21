// The gateway's own pages with the Worker called directly (no wrangler, so these never skip): /join
// whatever the rest of the gateway is doing, and what a guest is told without JavaScript.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { setupCode } from '@dex/core/remote';
import { runJoin } from './join-page.ts';

registerHooks({
  resolve: (spec, ctx, next) => (spec === 'cloudflare:workers' ? { url: 'stub:workers', shortCircuit: true } : next(spec, ctx)),
  load: (url, ctx, next) => (url === 'stub:workers' ? { format: 'module', shortCircuit: true, source: 'export class DurableObject {}' } : next(url, ctx)),
});
const worker = (await import('../src/index.ts')).default as unknown as { fetch(req: Request, env: unknown): Promise<Response> };

/** The gateway with what its relay answers when asked where the meeting pages are. */
const get = (path: string, home: () => Promise<Response>) => worker.fetch(new Request(`https://gw.example.workers.dev${path}`), { RELAY: { idFromName: (n: string) => n, get: () => ({ fetch: home }) } });
const office = { url: 'https://gw.example.workers.dev', hubId: 'hub1234567', fp: Array.from({ length: 32 }, () => 'AB').join(':'), name: 'Test office' };
const guest = `#${setupCode({ ...office, invite: 'DEX-ABCDE-FGH23' })}`;
const staff = `#${setupCode(office)}`;

test('/join answers even when the gateway cannot say where the browser page is', async () => {
  const broken: Array<[string, () => Promise<Response>]> = [
    ['the relay throws', async () => { throw new Error('Durable Object storage is unavailable'); }],
    ['an error page', async () => new Response('busy', { status: 503 })],
    ['not JSON', async () => new Response('<html>')],
    ['nothing', async () => new Response('null')],
    ['no address', async () => Response.json({ hubId: 'hub1234567' })],
    ['not an address', async () => Response.json({ site: 'javascript:alert(1)' })],
  ];
  for (const [why, home] of broken) {
    const r = await get('/join', home);
    assert.equal(r.status, 200, why);
    const raw = await r.text();
    const g = runJoin(raw, guest);
    assert.equal(g.to, null, why);
    assert.match(g.shown, /invited as a guest[\s\S]*nothing to install[\s\S]*not set up its browser page/i, why);
    assert.doesNotMatch(g.shown, /Install Dexterity|Download/, why);
    assert.match(runJoin(raw, staff).shown, /Install Dexterity Connect, then open it with this code/, why);
  }
});

test('/join takes a guest to the office\'s browser page when there is one, and leaves staff where they are', async () => {
  const raw = await (await get('/join', async () => Response.json({ site: 'https://meet.example.com' }))).text();
  assert.equal(runJoin(raw, guest).to, `https://meet.example.com/app/${guest}`);
  assert.equal(runJoin(raw, staff).to, null);
});

test('without JavaScript nobody is sent to the app: most people on these pages are guests', async () => {
  const none = async () => Response.json({});
  for (const path of ['/join', '/482-913-207', '/w/482913207']) {
    const r = await get(path, none);
    assert.equal(r.status, 200, path);
    const said = [...(await r.text()).matchAll(/<noscript>([\s\S]*?)<\/noscript>/g)].map((m) => m[1]).join(' ');
    assert.match(said, /needs JavaScript/, path);
    assert.doesNotMatch(said, /\bapp\b|install/i, path);
  }
});
