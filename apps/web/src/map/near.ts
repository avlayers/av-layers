/** Names of places on the map, and of lines between them. */
import { valueOf } from '@av/feed';
import { isSummit, isTown, type Name } from '@av/map';
import { distance, latLon, xNear, type Pos } from '@av/pilot';
import { minBy } from '@av/sky/math';
import { launchOfTurnpoint } from '../core/placeat.ts';
import { mapStage } from './MapView.tsx';

const SUMMIT_M = 600;
const VILLAGE_M = 3000;
const landNames = (): readonly Name[] => mapStage()?.land?.names() ?? [];
const awayFrom = (a: Pos, b: Pos): number => distance([xNear(a[0], b[0]), a[1]], b);
/** The town nearest to a position, at any distance. */
export const townNear = (at: Pos): string | null =>
  minBy(landNames().filter(isTown), one => awayFrom(one.at, at))?.text ?? null;
/** The summit at a place, else the nearest village, else its coordinates. */
export function nameAround(at: Pos): string {
  const names = landNames();
  const nearest = (list: readonly Name[], reach: number): string | null => {
    const name = minBy(list, one => awayFrom(one.at, at));
    return name && awayFrom(name.at, at) < reach ? name.text : null;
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

/** The launch at a turnpoint or a goal, else what is around it. */
export const nameOfTurn = (at: Pos): string => valueOf(launchOfTurnpoint(at))?.name || nameAround(at);
/** A line that ends this close to its start comes back, m. */
const BACK_M = 1500;
/** `Elfer – Serles`, or for a line that comes back its farthest turnpoint: `Elfer – Serles and back`. */
export function nameOfLine(points: readonly Pos[]): string {
  const [start, end] = [points[0]!, points.at(-1)!];
  const away = (at: Pos): number => distance(start, at);
  const isBack = points.length > 2 && away(end) < BACK_M;
  const goal = isBack ? minBy(points, at => -away(at))! : end;
  const names = [...new Set([start, goal].map(nameOfTurn))];
  return names.join(' – ') + (isBack && names.length > 1 ? ' and back' : '');
}
