/**
 * Publishes `--dock-clearance` on `app`, the pixels from the last shown dock's top edge to the bottom of the app (safe
 * area included), and `--rail-clearance`, the pixels from the top of the app to the right column's bottom edge. The
 * point card, Field row, map attribution and shortcut list keep clear of them in CSS; `point-camera.ts` measures the dock
 * itself. Stops when `signal` aborts.
 */
export function publishClearances(app: HTMLElement, signal: AbortSignal): void {
  const dock = app.querySelector<HTMLElement>('#map-controls'), rail = app.querySelector<HTMLElement>('#right-rail');
  if (!dock || typeof ResizeObserver !== 'function') return;
  const published = new Map<string, number>();
  // Writing a property restyles the whole app, so only a changed value is written.
  const write = (name: string, px: number) => {
    if (published.get(name) === px) return;
    published.set(name, px);
    app.style.setProperty(name, `${px}px`);
  };
  const publish = () => {
    const frame = app.getBoundingClientRect(), box = dock.getBoundingClientRect();
    // A hidden dock (route focus, downloads) keeps its last value, so the Field row returns where it was.
    if (box.height) write('--dock-clearance', Math.max(0, Math.ceil(frame.bottom - box.top)));
    if (rail) write('--rail-clearance', Math.max(0, Math.ceil(rail.getBoundingClientRect().bottom - frame.top)));
  };
  const observer = new ResizeObserver(publish);
  for (const el of [dock, app, rail]) if (el) observer.observe(el);
  publish();
  signal.addEventListener('abort', () => {
    observer.disconnect();
    for (const name of published.keys()) app.style.removeProperty(name);
  }, { once: true });
}
