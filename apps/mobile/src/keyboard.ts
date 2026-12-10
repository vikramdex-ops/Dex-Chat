// The on-screen keyboard: Android shrinks the WebView while it is up (adjustResize). While
// something editable has focus and the page is clearly shorter than it was, the page is marked
// (html[data-keyboard=open], phone.css) so the lens bar steps aside.

const editable = (el: Element | null) => !!el && (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'range', 'color', 'file'].includes(el.type)) || (el as HTMLElement).isContentEditable);

export function watchKeyboard(): void {
  let tallest = innerHeight;
  let width = innerWidth;
  const update = () => {
    if (innerWidth !== width) { width = innerWidth; tallest = innerHeight; } // turned: start again
    tallest = Math.max(tallest, innerHeight);
    const open = editable(document.activeElement) && tallest - innerHeight > 120;
    if (open) document.documentElement.dataset.keyboard = 'open'; else delete document.documentElement.dataset.keyboard;
  };
  addEventListener('resize', update);
  document.addEventListener('focusin', update);
  document.addEventListener('focusout', () => setTimeout(update, 0));
}
