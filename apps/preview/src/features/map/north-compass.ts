import type { Map } from 'maplibre-gl';

/** Below this a bearing or tilt, in degrees, counts as north up and flat: MapLibre snaps near-north rotations to exactly 0. */
const LEVEL_DEG = 0.05;

/**
 * The compass beside the search button: it shows while the map is rotated or tilted, its needle points north,
 * and a press eases back to north up and flat, where it fades out. Writes its state straight onto `button`, so a
 * gesture re-renders nothing; the JSX renders neither `data-shown` nor the needle's style.
 */
export function installNorthCompass(map: Map, button: HTMLElement, signal: AbortSignal, level?: () => void): void {
  const needle = button.querySelector('svg')!;
  const sync = () => {
    const bearing = map.getBearing(), shown = Math.abs(bearing) > LEVEL_DEG || map.getPitch() > LEVEL_DEG;
    // The needle points at north. Not eased in CSS: bearings wrap at ±180°, and an eased turn would spin the long way round.
    needle.style.transform = `rotate(${-bearing}deg)`;
    if (shown === button.hasAttribute('data-shown')) return;
    button.toggleAttribute('data-shown', shown);
    // Hiding takes it out of the tab order, so keyboard focus moves to the search button (the map without one). A pointer press leaves focus alone.
    if (!shown && button.matches(':focus-visible')) {
      const search = document.querySelector<HTMLButtonElement>('#site-search-open');
      (search && !search.disabled ? search : map.getCanvas()).focus({ preventScroll: true });
    }
  };
  const reset = () => {
    if (map.getTerrain?.() && level) level();
    else map.easeTo({ bearing: 0, pitch: 0 });
  };
  map.on('rotate', sync); map.on('pitch', sync);
  button.addEventListener('click', reset);
  sync();
  signal.addEventListener('abort', () => { map.off('rotate', sync); map.off('pitch', sync); button.removeEventListener('click', reset); }, { once: true });
}
