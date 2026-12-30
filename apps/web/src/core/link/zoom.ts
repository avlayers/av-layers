/** Links and stored views share the same centre and zoom. */
import { scaleOf, zoomOf, type View } from '@av/map';
import { latLon } from '@av/pilot';
import { clamp } from '@av/sky/math';

const MIN = 3;
const MAX = 17;
export const scaleOfZoom = (zoom: number): number => scaleOf(clamp(zoom, MIN, MAX));

export function viewParts({ x, y, k }: View) {
  const { lat, lon } = latLon([x, y]);
  return { lat: lat.toFixed(4), lon: lon.toFixed(4), z: zoomOf(k).toFixed(2) };
}
