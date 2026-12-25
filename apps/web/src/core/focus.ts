/** Fields that wait for words. */
const AFTER_DRAW_MS = 60;
/** Puts the keyboard into a field that comes with the next draw, on phones that allow it. What it holds is selected. */
export function focusLater(selector: string): void {
  if (typeof document === 'undefined') return;
  setTimeout(() => {
    const field = document.querySelector<HTMLInputElement>(selector);
    field?.focus({ preventScroll: true });
    field?.select();
  }, AFTER_DRAW_MS);
}
