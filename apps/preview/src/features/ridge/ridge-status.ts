/** What the dock, Layers and the key say about Ridge without loading its drawing code. */
import { rgba } from '../../layers/bands';
import { scalarLayer } from '../../layers/registry';
import type { PreviewStore } from '../../stores/app-store';

/** Light ridge beats start below the thermal cutoff. From 0.6 m/s the two fields share colours. */
const climb = scalarLayer('thermal-velocity')!.stops.stone;
export const RIDGE_STOPS = [{ ...climb[0]!, at: 0.05 }, { ...climb[1]!, at: 0.1, a: 115 }, ...climb.slice(2)];
export const RIDGE_TOP_MPS = RIDGE_STOPS.at(-1)!.at;
export const climbGradient = `linear-gradient(90deg, ${RIDGE_STOPS.slice(1).map(stop => rgba([stop.r, stop.g, stop.b, stop.a])).join(', ')})`;

/** Experimental branding shared by the Ridge key, point-card popup, Layers tile, dock tooltip and Help. */
export const RIDGE_EXPERIMENTAL_LABEL = 'Experimental';
export const RIDGE_EXPERIMENTAL_NOTE = 'Slope lift from terrain and wind · still calibrating';

/** Why Ridge draws nothing in view, or null. */
export function ridgeStatusFor(ridge: boolean, ridgeFar?: boolean, ridgeFailed?: boolean): string | null {
  return ridgeFar ? 'Zoom in to see ridge lift' : ridge && ridgeFailed ? 'Ridge didn\'t load' : null;
}

/** Why Ridge draws nothing in view, or null. */
export function ridgeStatus(store: PreviewStore): string | null {
  const notices = store.view.notices.value;
  return ridgeStatusFor(store.view.intent.value.ridge, notices.ridgeFar, notices.ridgeFailed);
}
