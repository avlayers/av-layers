/**
 * Publishes `--dock-clearance` on `app`, the pixels from the bottom stack's top edge (`#map-controls`: Field dock, Place
 * sheet, Clock) to the bottom of the app (safe area included), `--rail-clearance`, the pixels from the top of the app
 * to the right column's bottom edge, and `--topbar-clearance`, the same to the top bar's bottom edge. The sheets, the route strip, the toasts and the map's credits keep clear of
 * them in CSS; `point-camera.ts` measures the stack itself. Stops when `signal` aborts.
 */
export function publishClearances(app: HTMLElement, signal: AbortSignal): void {
  const dock = app.querySelector<HTMLElement>('#map-controls'), rail = app.querySelector<HTMLElement>('#right-rail');
  const topbar = app.querySelector<HTMLElement>('#topbar');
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
    // A hidden dock (route focus, downloads) keeps its last value, so the Field dock returns where it was.
    if (box.height) write('--dock-clearance', Math.max(0, Math.ceil(frame.bottom - box.top)));
    if (rail) write('--rail-clearance', Math.max(0, Math.ceil(rail.getBoundingClientRect().bottom - frame.top)));
    // A hidden top bar (route focus, downloads) keeps its last value too: the credits stay under where it was.
    const top = topbar?.getBoundingClientRect();
    if (top?.height) write('--topbar-clearance', Math.max(0, Math.ceil(top.bottom - frame.top)));
  };
  const observer = new ResizeObserver(publish);
  for (const el of [dock, app, rail, topbar]) if (el) observer.observe(el);
  publish();
  signal.addEventListener('abort', () => {
    observer.disconnect();
    for (const name of published.keys()) app.style.removeProperty(name);
  }, { once: true });
}
