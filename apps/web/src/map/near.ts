/** What a bare point on the map is called: the summit it is on, else the nearest village, else where it lies. */
import type { Name } from '@av/map';
import { distance, latLon, type Pos } from '@av/pilot';
import { leastBy } from '@av/sky/math';
import { mapStage } from './MapView.tsx';

const SUMMIT_M = 600;
const VILLAGE_M = 6000;
const isSummit = ({ rank }: Name): boolean => rank >= 4;
export function nameAround(at: Pos): string {
  const names = mapStage()?.land?.names() ?? [];
  const nearest = (list: readonly Name[], reach: number): string | null => {
    const name = leastBy(list, one => distance(one.at, at));
    return name && distance(name.at, at) < reach ? name.text : null;
  };
  const { lat, lon } = latLon(at);
  return (
    nearest(names.filter(isSummit), SUMMIT_M) ??
    nearest(
      names.filter(name => !isSummit(name)),
      VILLAGE_M
    ) ??
    `${lat.toFixed(3)}°, ${lon.toFixed(3)}°`
  );
}
