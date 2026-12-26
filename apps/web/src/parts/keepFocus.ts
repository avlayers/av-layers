/** Runs a draw that can move elements to another place in their list. A browser takes the focus from a moved element, so it gets it back. */
export function keepFocus(draw: () => void): void {
  const before = document.activeElement as HTMLElement | null;
  draw();
  if (before?.isConnected && document.activeElement !== before) before.focus({ preventScroll: true });
}
