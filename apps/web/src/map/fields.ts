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
import { gridStep, type Stage } from '@av/map';
import type { Spot } from '@av/pilot';
import { Cache, perObject } from '@av/sky/cache';
import { mix } from '@av/sky/math';
import type { Scale } from '@av/tokens';
import type { Assessment } from '../core/assessment.ts';
import { fullHour, msOf } from '../core/clock.ts';
import { chosen, dataVersion, viewFeed } from '../core/feed.ts';
import { beforeDraw } from '../core/run.ts';
import { S, shownLayer } from '../core/state.ts';
import { viewArea, viewBox, viewScale, type Area } from '../core/view.ts';
import { LAYERS, type Colour } from './layers.ts';
import { mapHour, mapMoment } from './tools.ts';

/** Distance between two samples of the colours and of the storms, px. The feed gets it, so that nothing is lost between them. */
const SAMPLES = 12;
export const sampleStep = ({ view }: Stage): number => gridStep(view.k, SAMPLES);
/** Changes when data arrives, or with another model or reference of altitudes. */
const dataKey = (): string => `${S.model ?? ''}|${S.above}|${dataVersion()}`;
/** The height of the wind, as part of a key. */
export function heightKey(): string {
  const { height } = S.map;
  return 'metres' in height ? `${height.kind}${height.metres}` : height.kind;
}
/* the feed is asked again in every draw, so it knows which data are visible */
const winds = new Cache<string, Reading<WindField>>(12);
const fields = new Cache<string, Reading<Field>>(40);
beforeDraw(() => {
  winds.clear();
  fields.clear();
});
const keyOf = ({ box, step }: Area): string => [dataKey(), ...box.map(Math.round), step].join('|');
/** Least distance of two winds in a drawing, px: trails, barbs and numbers. */
const WINDS = 36;
/** The view for the drawn winds. With the speed as the coloured layer they are the ones of the colours. */
function windArea(): Area {
  const area = viewArea();
  return shownLayer() === 'speed' ? area : { ...area, step: gridStep(viewScale(), WINDS) };
}
const windField = (t: number, area = windArea()): Reading<WindField> =>
  winds.of(`${heightKey()}|${t}|${keyOf(area)}`, () =>
    viewFeed().wind(S.map.height, msOf(t), area.box, chosen(), area.step)
  );
export const fieldAt = (id: FieldId, t: number, area = viewArea()): Reading<Field> =>
  fields.of(`${id}|${t}|${keyOf(area)}`, () => viewFeed().field(id, msOf(t), area.box, chosen(), area.step));

type WindAt = WindField['at'];
type ValueAt = Field['at'];
/* the same function for the same values, so a drawing of them can stay */
const speedOf = perObject((wind: WindAt): ValueAt => (x, y) => {
  const blow = wind(x, y);
  return blow && Math.hypot(...blow);
});
const valuesOf = perObject(
  (field: Field): ValueAt =>
    (x, y) =>
      field.at(x, y)
);
const speedField = perObject(({ at, from }: WindField): Field => ({ at: speedOf(at), from }));
/** A field of the feed, or the wind speed. */
export type Values = 'speed' | FieldId;
/** Values at a full hour. The top of the lift is above the ground while altitudes are AGL. */
export function layerAt(id: Values, t: number, area = viewArea()): Reading<Field> {
  if (id === 'speed') return mapReading(windField(t, area), speedField);
  return fieldAt(id === 'top' && S.above ? 'rise' : id, t, area);
}
/** The scale of `vertical` stays the one of the last field while another hour loads, m/s. */
let strongest = 1;
/** The colours of a layer, and those for values below zero. */
export function scalesOf(id: Colour): { readonly up: Scale; readonly down: Scale | null } {
  strongest = valueOf(layerAt(id, mapHour()))?.strongest ?? strongest;
  const { scale, below } = LAYERS[id];
  return { up: scale(strongest), down: below?.(strongest) ?? null };
}
/** The values of a layer at the current time, or why it has none. */
export const layerReading = (id: Colour): Reading<Field> => layerAt(id, mapHour());
export const windReading = (t = mapHour()): Reading<WindField> => windField(t);
export const linesReading = (id: LineId, t = mapHour()): Reading<Lines> =>
  viewFeed().lines(id, fullHour(t), viewBox(), chosen());

/** Steps between two hours. */
const STEPS = 50;
/** Between two hours. Where one is unknown, the nearest hour counts. */
const blended =
  (from: WindField, to: WindField, share: number): WindAt =>
  (x, y) => {
    const a = from.at(x, y);
    const b = to.at(x, y);
    if (!a || !b) return share < 0.5 ? a : b;
    return [mix(a[0], b[0], share), mix(a[1], b[1], share)];
  };
const windAt = new Cache<'now', WindAt>(1);
/** Wind at the current moment, m/s to the east and north. The same function for the same wind. */
export function windNow(): WindAt | null {
  const t = mapMoment();
  const hour = Math.floor(t);
  const share = Math.round((t - hour) * STEPS) / STEPS;
  const from = valueOf(windField(hour));
  if (!from) return null;
  const to = share ? valueOf(windField(hour + 1)) : null;
  return windAt.of('now', () => (to ? blended(from, to, share) : (x, y) => from.at(x, y)), [from, to, share]);
}
/** The values of a layer at the current moment, SI units. The same function for the same values. */
export function valueReader(id: Colour): ValueAt | null {
  if (id === 'speed') {
    const wind = windNow();
    return wind && speedOf(wind);
  }
  const field = valueOf(layerAt(id, mapHour()));
  return field && valuesOf(field);
}
/** The value of a layer at a launch, as text: from its own forecast if the layer has one there, else from the map. */
export function textReader(id: Colour): (assessment: Assessment, spot: Spot) => string | null {
  const { at, step, ...info } = LAYERS[id];
  if (at) return at;
  /* the wind at a launch is not the one 10 m above the ground of the model */
  if (id === 'speed' && S.map.height.kind === 'surface')
    return ({ facts }) => (facts?.wind ? step(facts.wind.speed) : null);
  const read = valueReader(id);
  return (_, spot) => {
    const value = read?.(...spot.at) ?? null;
    return value === null ? null : (info.format ?? step)(value);
  };
}
