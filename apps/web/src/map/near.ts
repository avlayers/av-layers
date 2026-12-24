/** What a bare point on the map is called: the summit it is on, else the nearest village, else where it lies. */
import { distance, latLon, type Pos } from '@av/pilot';
import { mapStage } from './MapView.tsx';

const SUMMIT_M = 600;
const VILLAGE_M = 6000;
export function nameAround(at: Pos): string {
  let summit = '';
  let village = '';
  let high = SUMMIT_M;
  let near = VILLAGE_M;
  for (const { text, at: place, rank } of mapStage()?.land?.names() ?? []) {
    const d = distance(place, at);
    if (rank >= 4) {
      if (d < high) {
        high = d;
        summit = text;
      }
    } else if (d < near) {
      near = d;
      village = text;
    }
  }
  const { lat, lon } = latLon(at);
  return summit || village || `${lat.toFixed(3)}°, ${lon.toFixed(3)}°`;
}
