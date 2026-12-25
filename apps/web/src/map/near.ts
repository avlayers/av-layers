/** Name of a place on the map: its summit, else the nearest village, else its coordinates. */
import { isSummit, isTown, type Name } from '@av/map';
import { distance, latLon, type Pos } from '@av/pilot';
import { minBy } from '@av/sky/math';
import { mapStage } from './MapView.tsx';

const SUMMIT_M = 600;
const VILLAGE_M = 6000;
const landNames = (): readonly Name[] => mapStage()?.land?.names() ?? [];
/** The town nearest to a position, at any distance. */
export const townNear = (at: Pos): string | null =>
  minBy(landNames().filter(isTown), one => distance(one.at, at))?.text ?? null;
export function nameAround(at: Pos): string {
  const names = landNames();
  const nearest = (list: readonly Name[], reach: number): string | null => {
    const name = minBy(list, one => distance(one.at, at));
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
