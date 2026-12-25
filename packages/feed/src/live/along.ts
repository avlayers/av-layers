/** The air along a line, from places on it. */
import { distance, latLon, type Pos } from '@av/pilot';
import { leastBy } from '@av/sky/math';
import type { Along, Choice } from '../feed.ts';
import { blank, lackOf, LOADING, ready, valueOf, worstLack, type Reading } from '../reading.ts';
import type { Runs } from './runs/index.ts';
import type { Weeks } from './weeks.ts';

/** One place for each cell of the finest grid, but never more than this. */
const MOST_STOPS = 10;
/** Grid of a model that does not say, km. */
const USUAL_KM = 7;

/** Points on a line, `every` metres apart, with its first and last one. */
function stopsOn(points: readonly Pos[], every: number): Pos[] {
  const stops = [points[0]!];
  let left = every;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1]!, points[i]!];
    const metres = distance(a, b);
    for (; left < metres; left += every)
      stops.push([a[0] + ((b[0] - a[0]) * left) / metres, a[1] + ((b[1] - a[1]) * left) / metres]);
    left -= metres;
  }
  return [...stops, points.at(-1)!];
}
/** A place on the line without a forecast stays one: the next one that has some may lie over other mountains. */
export function airAlong(weeks: Weeks, runs: Runs, points: readonly Pos[], choice: Choice): Reading<Along> {
  if (points.length < 2) return blank('outside');
  const chain = runs.chain(latLon(points[0]!), choice);
  if (chain.state !== 'ready') return chain;
  const length = points.slice(1).reduce((sum, to, i) => sum + distance(points[i]!, to), 0);
  const cell = (chain.value[0]?.gridKm ?? USUAL_KM) * 1000;
  const stops = stopsOn(points, Math.max(cell, length / (MOST_STOPS - 1), 1));
  const answers = stops.map(at => weeks.whole(latLon(at), choice));
  if (answers.some(({ state }) => state === 'loading')) return LOADING;
  const lack = worstLack(answers.map(lackOf));
  if (lack && !answers.some(({ state }) => state === 'ready')) return lack;
  const places = answers.map((answer, i) => ({ at: stops[i]!, week: valueOf(answer) }));
  return ready({ near: at => leastBy(places, place => distance(place.at, at))!.week }, lack);
}
