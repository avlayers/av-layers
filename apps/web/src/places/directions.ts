import { latLon, type Pos } from '@av/pilot';

/** Directions to a place, in whatever map the phone has. */
export function directions(at: Pos): string {
  const { lat, lon } = latLon(at);
  return `https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(5)}%2C${lon.toFixed(5)}`;
}
