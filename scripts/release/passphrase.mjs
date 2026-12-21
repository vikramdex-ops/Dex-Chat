// The passphrase of the update signing key, as someone types it: never shown, never written down, never
// taken from the command line or the environment, where other programs could read it.

/** @param {string} prompt  @param {boolean} fromStdin one line on standard input (Build-Release.ps1 asked for it already) */
export async function readPassphrase(prompt, fromStdin = false) {
  const input = process.stdin;
  if (fromStdin) {
    const parts = [];
    for await (const c of input) parts.push(c);
    return Buffer.concat(parts).toString('utf8').replace(/^\uFEFF/, '').replace(/\r?\n[^]*$/, '');
  }
  if (!input.isTTY) throw new Error('the update signing key has a passphrase, which has to be typed: run this in a terminal window');
  process.stderr.write(prompt);
  input.setRawMode(true);
  input.setEncoding('utf8');
  let typed = '';
  try {
    for await (const chunk of input.iterator({ destroyOnReturn: false })) {
      // the arrow keys and their like send a sequence: not part of what is typed
      for (const ch of chunk.replace(/\u001b(\[[0-9;]*[ -/]*[@-~]|O.)?/g, '')) {
        if (ch === '\r' || ch === '\n') return typed;
        if (ch === '\u0003') throw new Error('cancelled');
        if (ch === '\b' || ch === '\u007f') typed = [...typed].slice(0, -1).join('');
        else if (ch >= ' ') typed += ch;
      }
    }
    return typed;
  } finally {
    input.setRawMode(false);
    input.pause();
    process.stderr.write('\n');
  }
}
