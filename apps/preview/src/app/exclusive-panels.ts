import { effect } from '@preact/signals';
import type { ReadonlySignal } from '@preact/signals';
import type { RouteWiring } from '../features/route/route-types';
import { routeOpen } from './route-wiring';

/**
 * The Windgram (point card) and the route planner never show together: whichever opens last wins. A forecast opened
 * while planning sets the route aside, and closing that forecast brings the route back as it was.
 */
export function installExclusivePanels(store: { readonly view: { readonly point: ReadonlySignal<{ readonly open: boolean }> } }, point: { close(): void }, route: Pick<RouteWiring, 'encoded' | 'restore'>, writeUrl: () => void, signal: AbortSignal): void {
  let pointWas = false, routeWas = false, aside: string | null = null;
  const stop = effect(() => {
    const pointOpen = store.view.point.value.open, planning = routeOpen.value;
    const pointNew = pointOpen && !pointWas, routeNew = planning && !routeWas, pointClosed = !pointOpen && pointWas;
    pointWas = pointOpen; routeWas = planning;
    if (pointOpen && planning) {
      // Both at once (a link carrying both): the route wins.
      if (routeNew || !pointNew) { aside = null; point.close(); return; }
      aside = route.encoded();
      route.restore(null, false);
      return;
    }
    if (planning) aside = null;
    if (pointClosed && aside !== null && !planning) {
      const back = aside;
      aside = null;
      route.restore(back, false);
      writeUrl();
    }
  });
  signal.addEventListener('abort', stop, { once: true });
}
