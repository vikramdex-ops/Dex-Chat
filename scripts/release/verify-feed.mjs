// Checks a feed file exactly as the installed apps will, before it is published: the same parseFeed()
// and the same built-in keys. Exits 1 when they would refuse it.
//
//   node scripts/release/verify-feed.mjs --feed feed/stable.json --channel stable --version 0.1.12
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { parseFeed } from '../../packages/core/src/feed.ts';

const { values: a } = parseArgs({ options: { feed: { type: 'string' }, channel: { type: 'string' }, version: { type: 'string' } } });
for (const k of ['feed', 'channel', 'version']) if (!a[k]) throw new Error(`--${k} is required`);
const feed = parseFeed(JSON.parse(fs.readFileSync(a.feed, 'utf8')));
if (!feed) { console.error(`STOPPED: installed apps would refuse ${a.feed}: it is not a feed signed with a key they trust.`); process.exit(1); }
if (feed.channel !== a.channel || feed.version !== a.version) { console.error(`STOPPED: ${a.feed} is ${feed.channel} ${feed.version}, not ${a.channel} ${a.version}.`); process.exit(1); }
console.log(`feed ${feed.channel} ${feed.version}: signature checked (${feed.assets.map((x) => x.platform).join(', ')})`);
