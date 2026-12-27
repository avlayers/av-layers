/** A small compass: the directions a launch works in, and the wind. */
import { f, towards, type Wind } from '../../math.ts';
import { isLight } from '../../rules.ts';
import { circle, path, placed } from '../../svg.ts';
import type { Failed } from './scene.ts';

interface Rose {
  /** Eight sectors from north: 2 good, 1 possible, 0 no. */
  readonly sectors: readonly number[];
  /** The directions are guessed from the ground. */
  readonly guessed?: boolean;
  /** Null: not known. */
  readonly wind: Wind | null;
  /** Of the direction. */
  readonly verdict?: Failed | undefined;
}
export function rose(cx: number, cy: number, r: number, { sectors, guessed = false, wind, verdict }: Rose): string {
  const rim = (angle: number): string => {
    const [east, north] = towards(angle, r);
    return `${f(cx + east)} ${f(cy - north)}`;
  };
  const arc = (_: number, i: number) => `M${rim(i * 45 - 20)}A${r} ${r} 0 0 1 ${rim(i * 45 + 20)}`;
  const arcs = [1, 2].map(rating => {
    const d = sectors.map((own, i) => (own === rating ? arc(own, i) : '')).join('');
    return d && path('works', d, { possible: rating === 1, guessed });
  });
  return circle('compass', cx, cy, r) + arcs.join('') + needle({ wind, verdict }, cx, cy, r);
}
function needle({ wind, verdict }: Pick<Rose, 'wind' | 'verdict'>, cx: number, cy: number, r: number): string {
  if (!wind) return path('needle', `M${cx - 4} ${cy - 4}l8 8m0 -8l-8 8`, { unknown: true });
  if (isLight(wind.speed)) return circle('needle', cx, cy, 3.5);
  /* from the rim, through the direction it comes from, to the centre */
  return placed({ x: cx, y: cy, turn: wind.from }, path('needle', `M0 ${2 - r}V2M-5.5 -5L0 2 5.5 -5`, { verdict }));
}
