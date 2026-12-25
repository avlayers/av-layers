/** A link to directions in the maps app of the device. */
import { latLon, type Pos } from '@av/pilot';

export function directions(at: Pos): string {
  const { lat, lon } = latLon(at);
  return `https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(5)}%2C${lon.toFixed(5)}`;
}
