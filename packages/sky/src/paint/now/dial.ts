/** A small compass: the directions a launch works in, and the wind. */
import { f, towards } from '../../math.ts';
import { circle, path, placed } from '../../svg.ts';

const CALM = 0.85;
interface Rose {
  /** Eight sectors from north: 2 good, 1 possible, 0 no. */
  readonly sectors: readonly number[];
  /** The directions are guessed from the ground. */
  readonly guessed?: boolean;
  /** Null: not known. */
  readonly wind: { readonly speed: number; readonly from: number } | null;
}
export function rose(cx: number, cy: number, r: number, { sectors, guessed = false, wind }: Rose): string {
  const rim = (angle: number): string => {
    const [east, north] = towards(angle, r);
    return `${f(cx + east)} ${f(cy - north)}`;
  };
  const arc = (_: number, i: number) => `M${rim(i * 45 - 20)}A${r} ${r} 0 0 1 ${rim(i * 45 + 20)}`;
  const arcs = [1, 2].map(rating => {
    const d = sectors.map((own, i) => (own === rating ? arc(own, i) : '')).join('');
    return d && path('works', d, { possible: rating === 1, guessed });
  });
  return circle('compass', cx, cy, r) + arcs.join('') + needle(wind, cx, cy, r);
}
function needle(wind: Rose['wind'], cx: number, cy: number, r: number): string {
  if (!wind) return path('needle', `M${cx - 4} ${cy - 4}l8 8m0 -8l-8 8`, { unknown: true });
  if (wind.speed < CALM) return circle('needle', cx, cy, 3.5);
  const d = `M0 ${r - 8}V${8 - r}M-5.5 ${14 - r}L0 ${7.5 - r} 5.5 ${14 - r}`;
  return placed({ x: cx, y: cy, turn: wind.from + 180 }, path('needle', d));
}
