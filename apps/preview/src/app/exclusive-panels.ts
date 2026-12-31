import { effect, signal } from '@preact/signals';
import type { ReadonlySignal } from '@preact/signals';
import type { RouteWiring } from '../features/route/route-types';
import { packsOpen } from './pack-wiring';
import { routeAside, routeOpen } from './route-wiring';

/** Whether the glide planner is open; lives here so startup never imports the glide chunk. */
export const glideOpen = signal(false);

/**
 * The Windgram (point card), the route planner, Glide and the download view never show together: whichever opens last
 * wins. A forecast or the download view opened while planning sets the route aside, and closing it brings the route
 * back as it was. Switching from Glide to another panel closes Glide instead of hiding it.
 */
export function installExclusivePanels(
  store: { readonly view: { readonly point: ReadonlySignal<{ readonly open: boolean }> } },
  point: { close(): void },
  route: (Pick<RouteWiring, 'encoded' | 'restore'> & Partial<Pick<RouteWiring, 'suspend'>>) | null,
  packs: { close(): void } | null,
  writeUrl: () => void,
  signal: AbortSignal,
  glide: { close(): void } | null = null
): { clearAside(): void } {
  let pointWas = false, routeWas = false, packsWas = false, glideWas = false, aside: string | null = null;
  const keep = (encoded: string | null) => { aside = encoded; routeAside.value = encoded !== null; };
  const setAside = () => {
    keep(route?.encoded() ?? null);
    if (route?.suspend) route.suspend(false);
    else route?.restore(null, false);
  };
  const stop = effect(() => {
    const pointOpen = store.view.point.value.open, planning = routeOpen.value, downloading = packsOpen.value, gliding = glideOpen.value;
    const pointNew = pointOpen && !pointWas, routeNew = planning && !routeWas, packsNew = downloading && !packsWas, glideNew = gliding && !glideWas;
    const closed = (!pointOpen && pointWas) || (!downloading && packsWas) || (!gliding && glideWas);
    pointWas = pointOpen; routeWas = planning; packsWas = downloading; glideWas = gliding;
    if (downloading && packsNew) {
      if (pointOpen) point.close();
      if (gliding) glide?.close();
      if (planning) setAside();
      return;
    }
    // A forecast, the route or Glide opened from the download view closes it; this effect runs again once it has.
    if (downloading && (pointNew || routeNew || glideNew)) { packs?.close(); return; }
    if (gliding && glideNew) {
      if (pointOpen) point.close();
      if (planning) setAside();
      return;
    }
    if (gliding && (pointNew || routeNew)) {
      glide?.close();
      if (pointOpen && planning) {
        if (routeNew || !pointNew) { keep(null); point.close(); }
        else setAside();
      }
      return;
    }
    if (pointOpen && planning) {
      // Both at once (a link carrying both): the route wins.
      if (routeNew || !pointNew) { keep(null); point.close(); return; }
      setAside();
      return;
    }
    if (planning) keep(null);
    if (closed && aside !== null && !planning && !pointOpen && !downloading && !gliding) {
      const back = aside;
      keep(null);
      route?.restore(back, false);
      writeUrl();
    }
  });
  signal.addEventListener('abort', stop, { once: true });
  return { clearAside: () => { keep(null); } };
}
