/** Values and wind of the view, cached between frames. */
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
import { fullHour, msOf } from '../core/clock.ts';
import { shownT } from '../core/clockwork.ts';
import { chosen, dataVersion, feed } from '../core/feed.ts';
import { S } from '../core/state.ts';
import { viewBox } from '../core/view.ts';
import type { Colour } from './layers.ts';

/** Changes when data arrives or another model is chosen. */
export const dataKey = (): string => `${S.model ?? ''}|${dataVersion()}`;
/** The height of the wind, as part of a key. */
export function heightKey(): string {
  const { height } = S.map;
  return 'metres' in height ? `${height.kind}${height.metres}` : height.kind;
}
/** Requests each hour of a view once and keeps the last few answers. */
function createCache<T>(max: number): (key: string, load: () => Reading<T>) => Reading<T> {
  const held = new Map<string, Reading<T>>();
  return (key, ask) => {
    const full = `${key}|${dataKey()}|${viewBox().map(Math.round).join()}`;
    const known = held.get(full);
    if (known) return known;
    const reading = ask();
    if (held.size > max) held.clear();
    held.set(full, reading);
    return reading;
  };
}
const winds = createCache<WindField>(12);
const fields = createCache<Field>(40);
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
/** A layer at a full hour. Wind speed is one of them. */
export const layerAt = (id: Colour, t: number): Reading<Field> =>
  id === 'speed' ? mapReading(windField(t), wind => ({ at: speedOf((x, y) => wind.at(x, y)) })) : fieldAt(id, t);
/** Why a layer has no values, or null. */
export const layerReading = (id: Colour): Reading<unknown> => layerAt(id, S.t);
export const windReading = (): Reading<WindField> => windField(S.t);
export const linesReading = (id: LineId): Reading<Lines> => feed().lines(id, fullHour(S.t), viewBox(), chosen());

/** Smaller shares of an hour count as the full hour. */
const BARELY = 0.02;
/** Wind at the current moment, m/s to the east and north, blended between two hours. */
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
/** The value of a layer at a place and moment, SI units. */
export function valueReader(id: Colour): Field['at'] | null {
  if (id === 'speed') {
    const wind = windNow();
    return wind && speedOf(wind);
  }
  const field = valueOf(fieldAt(id, S.t));
  return field && ((x, y) => field.at(x, y));
}
