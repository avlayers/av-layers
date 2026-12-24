/** What the forecast does not say is hatched. It must never look like a clear and calm sky. */
import { f } from '../../math.ts';
import { hatch } from '../../shapes/index.ts';
import type { Paper } from './paper.ts';

type Stretch = readonly [from: number, to: number];
/** Hours without an input, neighbours joined. */
function without({ airs, at, step }: Paper, input: 'levels' | 'cloud'): Stretch[] {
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
  const cloudless = without(paper, 'cloud').filter(([a, b]) => !blind.some(([p, q]) => a >= p - 1 && b <= q + 1));
  if (!blind.length && !cloudless.length) return '';
  const sheet =
    (y: number, height: number) =>
    ([a, b]: Stretch) =>
      `<rect x="${f(a)}" y="${y}" width="${f(b - a)}" height="${f(height)}" fill="url(#${id}h)"/>`;
  return `<defs>${hatch(`${id}h`, small ? 5 : 8)}</defs>${blind.map(sheet(top, floor - top)).join('')}${cloudless.map(sheet(0, small ? 5 : 11)).join('')}`;
}
