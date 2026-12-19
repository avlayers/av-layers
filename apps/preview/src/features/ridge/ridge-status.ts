/** What the dock, Layers and the key say about Ridge without loading its drawing code. */
import { rgba } from '../../layers/bands';
import { scalarLayer } from '../../layers/registry';
import type { PreviewStore } from '../../stores/app-store';

/** Climb's record: Ridge draws net climb on its ramp and range. */
export const CLIMB = scalarLayer('thermal-velocity')!;
/** Ridge's swatch. */
export const climbGradient = `linear-gradient(90deg, ${CLIMB.stops.stone.slice(1).map(stop => rgba([stop.r, stop.g, stop.b, Math.max(stop.a, 40)])).join(', ')})`;

/** Why Ridge draws nothing in view, or null. */
export function ridgeStatus(store: PreviewStore): string | null {
  const notices = store.view.notices.value;
  return notices.ridgeFar ? 'Zoom in to see ridge lift' : store.view.intent.value.ridge && notices.ridgeFailed ? 'Ridge didn\'t load' : null;
}
