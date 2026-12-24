/** The air along a line, from places on it. */
import { distance, latLon, type Pos } from '@av/pilot';
import type { Along, Choice } from '../feed.ts';
import { blank, LOADING, ready, type Reading } from '../reading.ts';
import type { Runs } from './runs.ts';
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
export function airAlong(weeks: Weeks, runs: Runs, points: readonly Pos[], choice: Choice): Reading<Along> {
  if (points.length < 2) return blank('outside');
  const chain = runs.chain(latLon(points[0]!), choice);
  if (chain.state !== 'ready') return chain;
  const length = points.slice(1).reduce((sum, to, i) => sum + distance(points[i]!, to), 0);
  const cell = (chain.value[0]?.gridKm ?? USUAL_KM) * 1000;
  const stops = stopsOn(points, Math.max(cell, length / (MOST_STOPS - 1), 1));
  const answers = stops.map(at => weeks.whole(latLon(at), choice));
  if (answers.some(({ state }) => state === 'loading')) return LOADING;
  const known = answers.flatMap((answer, i) =>
    answer.state === 'ready' ? [{ at: stops[i]!, week: answer.value }] : []
  );
  if (!known.length) return answers[0] as Reading<never>;
  return ready({
    near: at => known.reduce((a, b) => (distance(b.at, at) < distance(a.at, at) ? b : a)).week
  });
}
