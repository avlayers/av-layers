/**
 * Publish the bottom stack's depth, the rail and top bar's bottom edges, and the notice stack's height in CSS pixels.
 * Sheets, tools and credits use the clearances until abort. The point camera measures the dock directly.
 */
export function publishClearances(app: HTMLElement, signal: AbortSignal): void {
  const dock = app.querySelector<HTMLElement>('#map-controls'), rail = app.querySelector<HTMLElement>('#right-rail');
  const topbar = app.querySelector<HTMLElement>('#topbar'), toasts = app.querySelector<HTMLElement>('#toasts');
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
    if (toasts) write('--toast-height', toasts.offsetHeight);
  };
  const observer = new ResizeObserver(publish);
  for (const el of [dock, app, rail, topbar, toasts]) if (el) observer.observe(el);
  publish();
  signal.addEventListener('abort', () => {
    observer.disconnect();
    for (const name of published.keys()) app.style.removeProperty(name);
  }, { once: true });
}
