/** New air arriving: a wall that leans over what it pushes away, behind the clouds. */
import type { Thing } from '../../day/index.ts';
import { INK } from '../../ink.ts';
import { clamp, f, mix } from '../../math.ts';
import type { Pt } from '../../shapes/index.ts';
import type { Paper } from './paper.ts';

const LOOK = {
  front: { ink: INK.front, lean: 1.5 },
  breeze: { ink: INK.breeze, lean: 0.9 },
  outflow: { ink: INK.dark, lean: 0.9 }
} as const;
type Arrival = keyof typeof LOOK;

/** A cubic curve through its four points, `share` of the way along. */
function onCurve([a, b, c, d]: readonly Pt[], share: number): Pt {
  const rest = 1 - share;
  const along = (i: 0 | 1) =>
    rest ** 3 * a[i] + 3 * rest * rest * share * b[i] + 3 * rest * share * share * c[i] + share ** 3 * d[i];
  return [along(0), along(1)];
}

function wall({ id, x, y, floor, hourWide, small }: Paper, thing: Thing): string {
  const kind = thing.kind as Arrival;
  const { ink, lean } = LOOK[kind];
  const foot = x(thing.hours[0]);
  const top = Math.max(-6, y(thing.hi[0]));
  const run = clamp(hourWide * lean, 6, 40);
  const head = foot + run;
  const edge: readonly Pt[] = [
    [foot, floor],
    [foot - 5, floor - 14],
    [foot + run * 0.18, mix(floor, top, 0.5)],
    [head, top]
  ];
  const nose = `M${f(foot)} ${f(floor)}C${edge
    .slice(1)
    .map(([px, py]) => `${f(px)} ${f(py)}`)
    .join(' ')}`;
  const tail =
    kind === 'front'
      ? `L${f(head + hourWide * 2.2)} ${f(top)}L${f(foot + hourWide * 2.6)} ${f(floor)}`
      : `C${f(head + hourWide)} ${f(top - 2)} ${f(head + hourWide * 1.6)} ${f(top + 3)} ${f(head + hourWide * 2.4)} ${f(top + (floor - top) * 0.25)}L${f(head + hourWide * 2.4)} ${f(floor)}`;
  const name = `${id}${kind[0]}w`;
  const body = `<defs><linearGradient id="${name}" gradientUnits="userSpaceOnUse" x1="${f(foot)}" x2="${f(head + hourWide * 2.3)}" y1="0" y2="0"><stop offset="0" stop-color="${ink}" stop-opacity=".42"/><stop offset="1" stop-color="${ink}" stop-opacity="0"/></linearGradient></defs><path d="${nose}${tail}Z" fill="url(#${name})"/><path d="${nose}" fill="none" stroke="${ink}" stroke-width="${small ? 1.8 : 3}" stroke-linecap="round"/>`;
  if (small) return body;
  /* teeth show which way it moves */
  const teeth = kind === 'front' ? Math.max(2, Math.round((floor - top) / 44)) : 2;
  const tooth = (_: unknown, i: number): string => {
    const share = (i + 0.6) / teeth;
    const [ax, ay] = onCurve(edge, share);
    const [bx, by] = onCurve(edge, Math.min(1, share + 11 / (floor - top + 1)));
    return `<path d="M${f(ax)} ${f(ay)}L${f(bx)} ${f(by)}L${f((ax + bx) / 2 - 9)} ${f((ay + by) / 2 - 3)}Z" fill="${ink}"/>`;
  };
  return body + Array.from({ length: teeth }, tooth).join('');
}
export const arrivals = (paper: Paper): string =>
  [...paper.all('front'), ...paper.all('breeze'), ...paper.all('outflow')].map(thing => wall(paper, thing)).join('');
