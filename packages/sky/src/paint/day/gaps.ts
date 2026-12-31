/** Hatching over the hours the forecast lacks. */
import { hatching, rect } from '../../svg.ts';
import type { Paper } from './paper.ts';

type Stretch = readonly [from: number, to: number];
/** Hours without an input, neighbours joined. */
function without({ airs, at, step }: Paper, input: 'levels' | 'cloud' | 'rain'): Stretch[] {
  const out: Stretch[] = [];
  for (const { hour, missing } of airs) {
    if (!missing.has(input)) continue;
    const from = at(hour.hour - step / 2);
    const to = at(hour.hour + step / 2);
    const last = out.at(-1);
    if (last && from - last[1] < 1) out[out.length - 1] = [last[0], to];
    else out.push([from, to]);
  }
  return out;
}
export function gaps(paper: Paper): string {
  const { id, top, floor, small } = paper;
  const blind = without(paper, 'levels');
  const outside = ([a, b]: Stretch) => !blind.some(([p, q]) => a >= p - 1 && b <= q + 1);
  const cloudless = without(paper, 'cloud').filter(outside);
  const dryless = without(paper, 'rain').filter(outside);
  if (!blind.length && !cloudless.length && !dryless.length) return '';
  const sheet =
    (y: number, height: number) =>
    ([a, b]: Stretch) =>
      rect('', { x: a, y, width: b - a, height }, { fill: `${id}h` });
  /* without cloud heights only the top is hatched, without rain only the bottom, where it would fall */
  const strip = small ? 5 : 11;
  const hatched = [
    ...blind.map(sheet(top, floor - top)),
    ...cloudless.map(sheet(0, strip)),
    ...dryless.map(sheet(floor - strip, strip))
  ];
  return hatching(`${id}h`, small ? 5 : 8) + hatched.join('');
}
