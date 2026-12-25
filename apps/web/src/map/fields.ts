/** Values and wind over the view, kept between frames. */
import {
  mapReading,
  valueOf,
  type Field,
  type FieldId,
  type LineId,
  type Lines,
  type Reading,
  type WindField
} from '@av/feed';
import { mix } from '@av/sky/math';
import { shownT } from '../core/clockwork.ts';
import { S } from '../core/state.ts';
import { chosen, feed, feedVersion, fullHour, msOf, viewBox } from '../core/world.ts';
import type { Colour } from './layers.ts';

/** Changes when the feed learned something, or another forecast speaks. */
export const stamp = (): string => `${S.model ?? ''}|${feedVersion()}`;
/** The height the pilot chose for the wind, as part of a key. */
export function heightKey(): string {
  const { height } = S.map;
  return 'metres' in height ? `${height.kind}${height.metres}` : height.kind;
}
/** Asks once for each hour of a view and keeps the answers of the last few. */
function keeper<T>(most: number): (key: string, ask: () => Reading<T>) => Reading<T> {
  const held = new Map<string, Reading<T>>();
  return (key, ask) => {
    const full = `${key}|${stamp()}|${viewBox().map(Math.round).join()}`;
    const known = held.get(full);
    if (known) return known;
    const answer = ask();
    if (held.size > most) held.clear();
    held.set(full, answer);
    return answer;
  };
}
const winds = keeper<WindField>(12);
const fields = keeper<Field>(40);
const windField = (t: number): Reading<WindField> =>
  winds(`${heightKey()}|${t}`, () => feed().wind(S.map.height, msOf(t), viewBox(), chosen()));
export const fieldAt = (id: FieldId, t: number): Reading<Field> =>
  fields(`${id}|${t}`, () => feed().field(id, msOf(t), viewBox(), chosen()));

type WindAt = WindField['at'];
const speedOf =
  (wind: WindAt): Field['at'] =>
  (x, y) => {
    const blow = wind(x, y);
    return blow && Math.hypot(...blow);
  };
/** A layer at a whole hour. The speed of the wind is a layer too. */
export const layerAt = (id: Colour, t: number): Reading<Field> =>
  id === 'speed' ? mapReading(windField(t), wind => ({ at: speedOf((x, y) => wind.at(x, y)) })) : fieldAt(id, t);
/** Why a layer shows nothing, if it does. */
export const layerReading = (id: Colour): Reading<unknown> => layerAt(id, S.t);
export const windReading = (): Reading<WindField> => windField(S.t);
export const linesReading = (id: LineId): Reading<Lines> => feed().lines(id, fullHour(S.t), viewBox(), chosen());

/** Shares of an hour that count as the hour itself. */
const BARELY = 0.02;
/** Wind at the moment on the screen, m/s to the east and to the north. While time moves two hours are blended, so nothing jumps. */
export function windNow(): WindAt | null {
  const t = shownT();
  const hour = Math.floor(t);
  const share = t - hour;
  const from = valueOf(windField(hour));
  const to = share > BARELY ? valueOf(windField(hour + 1)) : null;
  if (!from) return null;
  if (!to) return (x, y) => from.at(x, y);
  return (x, y) => {
    const a = from.at(x, y);
    const b = to.at(x, y);
    return a && b ? [mix(a[0], b[0], share), mix(a[1], b[1], share)] : (a ?? b);
  };
}
/** The layer's own value at a place and moment, in SI units. */
export function valueReader(id: Colour): Field['at'] | null {
  if (id === 'speed') {
    const wind = windNow();
    return wind && speedOf(wind);
  }
  const field = valueOf(fieldAt(id, S.t));
  return field && ((x, y) => field.at(x, y));
}
