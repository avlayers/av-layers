/** The ground of the model, where it is above the lower edge of the sheet. A launch can be higher or lower. */
import { f } from '../../math.ts';
import { path } from '../../svg.ts';
import type { Paper } from './paper.ts';

/** Least height above the lower edge, m. */
const MIN = 40;
export function modelGround({ airs, lo, y, at, left, right, floor, big }: Paper): string {
  if (!big || airs.every(({ hour }) => hour.ground < lo + MIN)) return '';
  const line = airs.map(({ hour }) => `L${f(at(hour.hour))} ${f(y(hour.ground))}`).join('');
  const [first, last] = [airs[0].hour, airs.at(-1)!.hour];
  const d = `M${f(left)} ${f(floor + 2)}V${f(y(first.ground))}${line}L${f(right)} ${f(y(last.ground))}V${f(floor + 2)}Z`;
  return path('model-ground', d);
}
