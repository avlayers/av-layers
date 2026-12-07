import type { Map } from 'maplibre-gl';

/** Below this a bearing or tilt, in degrees, counts as north up and flat: MapLibre snaps near-north rotations to exactly 0. */
const LEVEL_DEG = 0.05;

/** Whether the compass shows, and the needle's turn so it points at true north. */
export function northState(bearing: number, pitch: number): { shown: boolean; turn: number } {
  return { shown: Math.abs(bearing) > LEVEL_DEG || pitch > LEVEL_DEG, turn: -bearing };
}

/**
 * The compass beside the search button: it shows while the map is rotated or tilted, its needle points north,
 * and a press eases back to north up and flat, where it fades out. Writes its state straight onto `button`, so a
 * gesture re-renders nothing; the JSX renders neither `data-shown` nor the needle's style.
 */
export function installNorthCompass(map: Map, button: HTMLElement, signal: AbortSignal): void {
  const needle = button.querySelector('svg')!;
  const sync = () => {
    const { shown, turn } = northState(map.getBearing(), map.getPitch());
    // Not eased in CSS: bearings wrap at ±180°, and an eased turn would spin the long way round.
    needle.style.transform = `rotate(${turn}deg)`;
    if (shown === button.hasAttribute('data-shown')) return;
    button.toggleAttribute('data-shown', shown);
    // Hiding takes it out of the tab order: a keyboard's focus goes to its neighbour, not to the page. A press by pointer leaves focus alone.
    if (!shown && document.activeElement === button && button.matches(':focus-visible')) {
      const search = document.querySelector<HTMLButtonElement>('#site-search-open');
      (search && !search.disabled ? search : map.getCanvas()).focus({ preventScroll: true });
    }
  };
  const reset = () => map.easeTo({ bearing: 0, pitch: 0 });
  map.on('rotate', sync); map.on('pitch', sync);
  button.addEventListener('click', reset);
  sync();
  signal.addEventListener('abort', () => { map.off('rotate', sync); map.off('pitch', sync); button.removeEventListener('click', reset); }, { once: true });
}
