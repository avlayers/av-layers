/** New air that moves in: a front, a breeze or the outflow of a storm. */
import type { Thing } from '../../day/index.ts';
import { clamp, f, mix } from '../../math.ts';
import type { Pt } from '../../shapes/index.ts';
import { gradient, path, type Data } from '../../svg.ts';
import type { Paper } from './paper.ts';

/** How far the edge leans over what it pushes away, in hours. */
const LEAN = { front: 1.5, breeze: 0.9, outflow: 0.9 } as const;
type Arrival = keyof typeof LEAN;

/** A cubic curve through its four points, `share` of the way along. */
function onCurve([a, b, c, d]: readonly Pt[], share: number): Pt {
  const rest = 1 - share;
  const along = (i: 0 | 1) =>
    rest ** 3 * a[i] + 3 * rest * rest * share * b[i] + 3 * rest * share * share * c[i] + share ** 3 * d[i];
  return [along(0), along(1)];
}

function arrival({ id, x, y, floor, hourWide, small }: Paper, thing: Thing): string {
  const kind = thing.kind as Arrival;
  const is: Data = { arrival: kind };
  const foot = x(thing.hours[0]);
  const top = Math.max(-6, y(thing.hi[0]));
  const run = clamp(hourWide * LEAN[kind], 6, 40);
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
  const fade = gradient(
    name,
    [
      ['arrival-air', 0, is],
      ['arrival-air clear', 1, is]
    ],
    { x1: foot, x2: head + hourWide * 2.3 }
  );
  const body = fade + path('', `${nose}${tail}Z`, { fill: name }) + path('arrival-edge', nose, is);
  if (small) return body;
  /* teeth on the side it moves to */
  const count = kind === 'front' ? Math.max(2, Math.round((floor - top) / 44)) : 2;
  const tooth = (_: unknown, i: number): string => {
    const share = (i + 0.6) / count;
    const [ax, ay] = onCurve(edge, share);
    const [bx, by] = onCurve(edge, Math.min(1, share + 11 / (floor - top + 1)));
    return `M${f(ax)} ${f(ay)}L${f(bx)} ${f(by)}L${f((ax + bx) / 2 - 9)} ${f((ay + by) / 2 - 3)}Z`;
  };
  return body + path('arrival-teeth', Array.from({ length: count }, tooth).join(''), is);
}
export const arrivals = (paper: Paper): string =>
  [...paper.all('front'), ...paper.all('breeze'), ...paper.all('outflow')].map(thing => arrival(paper, thing)).join('');
