import { effect, signal } from '@preact/signals';
import type { ReadonlySignal } from '@preact/signals';
import type { RouteWiring } from '../features/route/route-types';

/** The shell can observe every panel before the lazy planners load. Only wiring reports visibility. */
const visibility = { route: signal(false), aside: signal(false), packs: signal(false), glide: signal(false) };
export const routeOpen: ReadonlySignal<boolean> = visibility.route;
export const routeAside: ReadonlySignal<boolean> = visibility.aside;
export const packsOpen: ReadonlySignal<boolean> = visibility.packs;
export const glideOpen: ReadonlySignal<boolean> = visibility.glide;
export function reportPanel(panel: keyof typeof visibility, open: boolean): void {
  visibility[panel].value = open;
}

type Panel = 'point' | 'route' | 'packs' | 'glide';

/** Claim the next panel before loading it. Only its owner can consume that request, once. */
export function createPanelRequests(signal: AbortSignal) {
  let pending: { panel: Panel } | null = null;
  function cancel() {
    const hadRequest = pending !== null;
    pending = null;
    return hadRequest;
  }
  return {
    cancel,
    escape() {
      const point = pending?.panel === 'point';
      // A point can already have reserved its card. Escape must also dismiss that card.
      return cancel() && !point;
    },
    request(panel: Panel) {
      const mine = pending = { panel };
      return () => !signal.aborted && pending === mine && cancel();
    }
  };
}

/**
 * The Windgram (point card), the route planner, Glide and the download view never show together: whichever opens last
 * wins. A forecast or the download view opened while planning sets the route aside, and closing it brings the route
 * back as it was. Switching from Glide to another panel closes Glide instead of hiding it.
 */
export function installExclusivePanels(
  store: { readonly view: { readonly point: ReadonlySignal<{ readonly open: boolean }> } },
  point: { close(): void },
  route: Pick<RouteWiring, 'suspend'> | null,
  packs: { close(): void } | null,
  signal: AbortSignal,
  glide: { close(): void } | null = null
): { clearAside(): void } {
  let active: Panel | null = null;
  // The session owns the whole briefing. Restoring the line as a new link would lose its warnings.
  let aside: ReturnType<RouteWiring['suspend']>;
  const keep = (resume?: typeof aside) => { aside = resume; visibility.aside.value = !!resume; };
  const stop = effect(() => {
    const visible = { point: store.view.point.value.open, route: routeOpen.value, packs: packsOpen.value, glide: glideOpen.value };
    // A link that initially opens both the route and the point gives priority to the route.
    const next = (['packs', 'glide', 'route', 'point'] as const).find(panel => visible[panel] && active !== panel);
    if (next) {
      active = next;
      if (next === 'route') keep();
      else if (visible.route) keep(route?.suspend(false));
      if (next !== 'point' && visible.point) point.close();
      if (next !== 'glide' && visible.glide) glide?.close();
      if (next !== 'packs' && visible.packs) packs?.close();
      return;
    }
    if (!active || visible[active]) return;
    active = null;
    if (aside) {
      const back = aside;
      keep();
      back(false);
    }
  });
  signal.addEventListener('abort', () => { stop(); keep(); }, { once: true });
  return { clearAside: () => { keep(); } };
}
