// Android's Back (the button or the edge swipe). The shared UI has no history of its own, so
// Back walks out of it the way a person expects on a phone, one step each time:
//   1. whatever Escape closes: the dialog, menu or sheet on top (a call shrinks to its chip);
//   2. the screen's own "Back to …" button (a conversation back to the Switchboard, a ticket to
//      the queue, a note to the notes);
//   3. another lens back to the first one (Pulse);
//   4. on Pulse: the app goes to the background, as Home would (it keeps its connection).

/** Did something leave the page within a moment (a dialog, menu or sheet closing)? */
function changes(within: number, act: () => void): Promise<boolean> {
  return new Promise((resolve) => {
    let changed = false;
    const obs = new MutationObserver((records) => { if (records.some((r) => r.removedNodes.length)) changed = true; });
    obs.observe(document.body, { childList: true, subtree: true });
    act();
    setTimeout(() => { obs.disconnect(); resolve(changed); }, within);
  });
}

const visible = (el: Element) => (el as HTMLElement).getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';

export async function goBack(toBackground: () => void): Promise<void> {
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  const closed = await changes(250, () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  });
  if (closed) return;
  const back = [...document.querySelectorAll<HTMLButtonElement>('button[aria-label^="Back to"]')].filter(visible);
  if (back.length) { back[back.length - 1].click(); return; }
  const lenses = [...document.querySelectorAll<HTMLButtonElement>('.lens-dock .lens')];
  if (lenses.length && lenses[0].getAttribute('aria-current') !== 'page') { lenses[0].click(); return; }
  toBackground();
}
