/** The forecast along lines: one for every 2 km. */
import { ready, type Along, type Choice, type Reading } from '@av/feed';
import { latLon, type Pos } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { isInside, type Outside } from './outside.ts';
import type { createWeeks } from './weeks.ts';

/** Distance between two forecasts, world units. */
const APART = 28;
const MAX = 20;
const onGrid = ([x, y]: Pos): Pos => [Math.round(x / APART) * APART, Math.round(y / APART) * APART];

export function createLines(outside: Outside, weeks: ReturnType<typeof createWeeks>) {
  const known = new Cache<string, Along>(MAX);
  return {
    along(points: readonly Pos[], choice: Choice): Reading<Along> {
      const way = points.map(latLon);
      const shut = outside.shut(way.find(place => !isInside(place)) ?? way[0]);
      const { model, before = 0 } = choice;
      const make = (): Along => ({
        at: (point, ms) => (isInside(latLon(point)) ? (weeks.at(latLon(onGrid(point)), choice).at(ms) ?? null) : null)
      });
      return shut ?? ready(known.of([model, before, ...points].join('|'), make));
    },
    clear: () => known.clear()
  };
}
