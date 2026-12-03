/**
 * Publishes `--dock-clearance` on `app`: the pixels from the dock's top edge to the bottom of the app, safe
 * area included. The point card and map attribution keep clear of it in CSS; `point-camera.ts` measures the
 * dock itself. Stops when `signal` aborts.
 */
export function publishDockClearance(app: HTMLElement, signal: AbortSignal): void {
  const dock = app.querySelector<HTMLElement>('#map-controls');
  if (!dock || typeof ResizeObserver !== 'function') return;
  let published = -1;
  const publish = () => {
    // A hidden dock (the route planner's focus on a phone) clears nothing.
    const box = dock.getBoundingClientRect();
    const clearance = box.height ? Math.max(0, Math.ceil(app.getBoundingClientRect().bottom - box.top)) : 0;
    // Writing the property restyles the whole app, so only a changed value is written.
    if (clearance === published) return;
    published = clearance;
    app.style.setProperty('--dock-clearance', `${clearance}px`);
  };
  const observer = new ResizeObserver(publish);
  observer.observe(dock);
  observer.observe(app);
  publish();
  signal.addEventListener('abort', () => { observer.disconnect(); app.style.removeProperty('--dock-clearance'); }, { once: true });
}
