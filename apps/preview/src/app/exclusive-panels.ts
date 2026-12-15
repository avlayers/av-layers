import { effect } from '@preact/signals';
import type { ReadonlySignal } from '@preact/signals';
import type { RouteWiring } from '../features/route/route-types';
import { packsOpen } from './pack-wiring';
import { routeOpen } from './route-wiring';

/**
 * The Windgram (point card), the route planner and the download view never show together: whichever opens last
 * wins. A forecast or the download view opened while planning sets the route aside, and closing it brings the route
 * back as it was. The download view is for downloading only: it closes the forecast.
 */
export function installExclusivePanels(store: { readonly view: { readonly point: ReadonlySignal<{ readonly open: boolean }> } }, point: { close(): void }, route: (Pick<RouteWiring, 'encoded' | 'restore'> & Partial<Pick<RouteWiring, 'suspend'>>) | null, packs: { close(): void } | null, writeUrl: () => void, signal: AbortSignal): void {
  let pointWas = false, routeWas = false, packsWas = false, aside: string | null = null;
  const setAside = () => {
    aside = route?.encoded() ?? null;
    if (route?.suspend) route.suspend(false);
    else route?.restore(null, false);
  };
  const stop = effect(() => {
    const pointOpen = store.view.point.value.open, planning = routeOpen.value, downloading = packsOpen.value;
    const pointNew = pointOpen && !pointWas, routeNew = planning && !routeWas, packsNew = downloading && !packsWas;
    const closed = (!pointOpen && pointWas) || (!downloading && packsWas);
    pointWas = pointOpen; routeWas = planning; packsWas = downloading;
    if (downloading && packsNew) {
      if (pointOpen) point.close();
      if (planning) setAside();
      return;
    }
    // A forecast or the route opened from the download view closes it; this effect runs again once it has.
    if (downloading && (pointNew || routeNew)) { packs?.close(); return; }
    if (pointOpen && planning) {
      // Both at once (a link carrying both): the route wins.
      if (routeNew || !pointNew) { aside = null; point.close(); return; }
      setAside();
      return;
    }
    if (planning) aside = null;
    if (closed && aside !== null && !planning && !pointOpen && !downloading) {
      const back = aside;
      aside = null;
      route?.restore(back, false);
      writeUrl();
    }
  });
  signal.addEventListener('abort', stop, { once: true });
}
