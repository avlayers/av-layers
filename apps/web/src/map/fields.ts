/** Values and wind of the view, cached between frames. */
import {
  mapReading,
  solarDayIndex,
  solarDayWindow,
  valueOf,
  type Field,
  type FieldId,
  type LineId,
  type Lines,
  type Reading,
  type WindField,
  type XcDay
} from '@av/feed';
import { gridStep, type Stage } from '@av/map';
import type { Spot } from '@av/pilot';
import { Cache, perObject } from '@av/air/cache';
import { clamp, DAY_MS, mix } from '@av/air/math';
import type { Scale } from '@av/tokens';
import type { Assessment } from '../core/assessment.ts';
import { clockNow, fullHour, msOf } from '../core/clock.ts';
import { chosen, dataVersion, viewFeed } from '../core/feed.ts';
import { extentAt } from '../core/forecast.ts';
import { beforeDraw } from '../core/run.ts';
import { middle, S, shownLayer } from '../core/state.ts';
import { dayOf, nearestHour, noonOf } from '../core/time.ts';
import { viewArea, viewBox, viewScale, type Area } from '../core/view.ts';
import { LAYERS, xcHazardText, type Colour } from './layers.ts';
import { isSurfaceDark } from '../paint/look.ts';
import { mapHour, mapMoment } from './tools.ts';

/** Distance between two samples of the colours and of the storms, px. The feed gets it, so that nothing is lost between them. */
const SAMPLES = 12;
export const sampleStep = ({ view }: Stage): number => gridStep(view.k, SAMPLES);
/** Changes when data arrives, or with another model or reference of altitudes. */
const dataKey = (): string => `${S.model ?? ''}|${S.above}|${dataVersion()}`;
/** Active XC options as part of a cache key. */
export const xcKey = (): string => `${S.xc.shape}|${S.xc.window}|${S.xc.polar}`;
/** Single integer hour used everywhere for XC evaluation (anchored to midday in Day mode; clamps only within the same solar & calendar day at 12:00+ solar). */
export function xcHour(): number {
  if (S.xc.window !== 'day') return nearestHour(mapMoment());
  const day = dayOf(mapHour());
  const noon = noonOf(day);
  const ms = msOf(noon);
  const place = middle();
  const ext = extentAt(place);
  const c = ext ? clamp(ms, ext.start, Math.min(ext.end, ext.mapUntil)) : ms;
  if (c === ms) return noon;
  const h = (c > ms ? Math.ceil : Math.floor)(clockNow().t(c));
  const m = msOf(h);
  const centre = Math.round(place.lon / 15) * 15;
  const same = (lon: number) => solarDayIndex(lon, m) === solarDayIndex(lon, ms);
  return dayOf(h) === day && (c > ms || m >= solarDayWindow(centre, ms).noonMs) && same(centre) && same(centre - 15)
    ? h
    : noon;
}
/** The date of a time on the clock, for Day mode at any longitude. */
export function xcDayAt(t: number): XcDay {
  const day = dayOf(t);
  return { date: Date.parse(clockNow().date(day)) / DAY_MS, noonMs: msOf(day * 24 + 12) };
}
/** The height of the wind, as part of a key. */
export function heightKey(): string {
  const { height } = S.map;
  return 'metres' in height ? `${height.kind}${height.metres}` : height.kind;
}
/* the feed is asked again in every draw, so it knows which data are visible */
const windFields = new Cache<string, Reading<WindField>>(12);
const fields = new Cache<string, Reading<Field>>(40);
beforeDraw(() => {
  windFields.clear();
  fields.clear();
});
const keyOf = ({ box, step }: Area): string => [dataKey(), ...box.map(Math.round), step].join('|');
/** Least distance of two winds in a drawing, px: trails, barbs and numbers. */
const WINDS = 36;
/** The view for the drawn winds. With the speed as the coloured layer they are the ones of the colours. */
export function windArea(): Area {
  const area = viewArea();
  return shownLayer() === 'speed' ? area : { ...area, step: gridStep(viewScale(), WINDS) };
}
const windField = (t: number, area = windArea()): Reading<WindField> =>
  windFields.of(`${heightKey()}|${t}|${keyOf(area)}`, () =>
    viewFeed().wind(S.map.height, msOf(t), area.box, chosen(), area.step)
  );
export const fieldAt = (id: FieldId, t: number, area = viewArea()): Reading<Field> =>
  fields.of(`${id}|${t}|${keyOf(area)}`, () => viewFeed().field(id, msOf(t), area.box, chosen(), area.step));

type At<V> = (x: number, y: number) => V | null | undefined;
type WindAt = At<readonly [east: number, north: number]>;
type ValueAt = At<number>;
/* the same function for the same values, so a drawing of them can stay */
const speedOf = perObject((wind: WindAt): ValueAt => (x, y) => {
  const blow = wind(x, y);
  return blow && Math.hypot(...blow);
});
const speedField = perObject(({ at, from }: WindField): Field => ({ at: speedOf(at), from }));
/** A field of the feed, XC reach, or the wind speed. */
type Values = 'speed' | 'xc' | FieldId;
/** Values at a full hour. The top of the lift is above the ground while altitudes are AGL. */
export function layerAt(id: Values, t: number, area = viewArea()): Reading<Field> {
  if (id === 'speed') return mapReading(windField(t, area), speedField);
  if (id === 'xc')
    return fields.of(`xc|${xcKey()}|${t}|${keyOf(area)}`, () =>
      viewFeed().xc(S.xc, msOf(t), area.box, chosen(), xcDayAt(t))
    );
  return fieldAt(id === 'top' && S.above ? 'rise' : id, t, area);
}
/** The scale of `vertical` stays the one of the last field while another hour loads, m/s. */
let strongest = 1;
/** The colours of a layer, and those for values below zero. */
export function scalesOf(id: Colour, isDark = isSurfaceDark()): { readonly up: Scale; readonly down: Scale | null } {
  strongest = valueOf(layerReading(id))?.strongest ?? strongest;
  const { scale, below } = LAYERS[id];
  return { up: scale(strongest, isDark), down: below?.(strongest) ?? null };
}
/** The values of a layer at the current time, or why it has none. */
export const layerReading = (id: Colour): Reading<Field> => layerAt(id, id === 'xc' ? xcHour() : mapHour());
export const windReading = (t = mapHour()): Reading<WindField> => windField(t);
export const linesReading = (id: LineId, t = mapHour()): Reading<Lines> =>
  viewFeed().lines(id, fullHour(t), viewBox(), chosen());

/** Steps between two hours. */
const STEPS = 50;
type Hourly<V> = (hour: number) => Reading<{ readonly at: At<V> }>;
/** The values at the current moment, between those of two hours. Where one of them has none, the nearest hour counts, as in the colours. */
function atMoment<K, V>(cache: Cache<K, At<V>>, key: K, read: Hourly<V>, blend: (a: V, b: V, share: number) => V) {
  const t = mapMoment();
  const hour = Math.floor(t);
  const share = Math.round((t - hour) * STEPS) / STEPS;
  const from = valueOf(read(hour));
  if (!from) return null;
  const to = share ? valueOf(read(hour + 1)) : null;
  const between = (x: number, y: number) => {
    const now = from.at(x, y);
    if (!to) return now;
    const next = to.at(x, y);
    if (now == null || next == null) return share < 0.5 ? now : next;
    return blend(now, next, share);
  };
  return cache.of(key, () => between, [from, to, share]);
}
const winds = new Cache<'now', WindAt>(1);
/** Wind at the current moment, m/s to the east and north. The same function for the same wind. */
export const windNow = (): WindAt | null =>
  atMoment(
    winds,
    'now',
    hour => windField(hour),
    (a, b, share) => [mix(a[0], b[0], share), mix(a[1], b[1], share)]
  );
const values = new Cache<Colour, ValueAt>(Object.keys(LAYERS).length);
/** The values of a layer at the current moment, SI units. The same function for the same values. */
export function valueReader(id: Colour): ValueAt | null {
  if (id === 'xc') return valueOf(layerAt('xc', xcHour()))?.at ?? null;
  if (id !== 'speed') return atMoment(values, id, hour => layerAt(id, hour), mix);
  const wind = windNow();
  return wind && speedOf(wind);
}
/** The value of a layer at a launch, as text: from its own forecast if the layer has one there, else from the map. */
export function textReader(id: Colour): (assessment: Assessment, spot: Spot) => string | null {
  const { at, step, format: fmt = step } = LAYERS[id];
  if (at) return at;
  /* the wind at a launch is not the one 10 m above the ground of the model */
  if (id === 'speed' && S.map.height.kind === 'surface')
    return ({ facts }) => (facts?.wind ? step(facts.wind.speed) : null);
  const xc = id === 'xc' ? valueOf(layerAt('xc', xcHour())) : null;
  const read = id === 'xc' ? xc?.at : valueReader(id);
  return (_, { at: pos }) => {
    if (xc?.hazardAt?.(...pos)) return xcHazardText();
    const v = read?.(...pos);
    return v == null ? null : fmt(v);
  };
}
