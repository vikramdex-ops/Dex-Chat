// Handing a received file to another app: the one place that does it. A phone app (.apk) or a script from a
// conversation is never started from here (the desktop's rule: packages/core/src/runnable.ts).
import { runsWhenOpened } from '@dex/core/runnable';

export async function openReceived(name: string, fetch: () => Promise<{ path: string }>, open: (f: { path: string; mime: string }) => Promise<void>, mimeOf: (name: string) => string): Promise<void> {
  if (runsWhenOpened(name)) throw new Error('Files of this kind can run or install something, so Dexterity Connect does not open them. You can save it instead.');
  const f = await fetch();
  await open({ path: f.path, mime: mimeOf(name) });
}
