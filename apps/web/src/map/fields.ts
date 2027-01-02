/** Values and wind of the view, cached between frames. */
import {
  blank,
  lackOf,
  mapReading,
  solarDayIndex,
  solarDayWindow,
  valueOf,
  type Feed,
  type Field,
  type FieldId,
  type LineId,
  type Lines,
  type Reading,
  type WindField,
  type XcDay
} from '@av/feed';
import { gridStep, type Stage } from '@av/map';
import { GROUND_CELL, metresPerUnit, squareAround, type Facts, type Pos, type Relief, type Spot } from '@av/pilot';
import { Cache, perObject } from '@av/air/cache';
import { clamp, DAY_MS, mix } from '@av/air/math';
import {
  beforeDraw,
  chosen,
  clockNow,
  dataVersion,
  dayOf,
  extentAt,
  fullHour,
  isWindShown,
  middle,
  msOf,
  nearestHour,
  noonOf,
  S,
  scrubAxis,
  shownLayer,
  viewArea,
  viewBox,
  viewFeed,
  viewScale,
  type Area,
  type Assessment
} from '@av/state';
import type { Scale } from '@av/tokens';
import { LAYERS, xcHazardText, type Colour } from './layers.ts';
import { isSurfaceDark } from '../paint/look.ts';
import { mapHour, mapMoment } from './tools.ts';

/** Distance between two samples of the colours and of the storms, px. The feed gets it, so that nothing is lost between them. */
export const SAMPLES = 12;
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
type WindReading = ReturnType<Feed['wind']>;
const windFields = new Cache<string, WindReading>(12);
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
function windField(t: number, area = windArea(), warm = false): WindReading {
  const read = () => viewFeed().wind(S.map.height, msOf(t), area.box, chosen(), area.step, !warm && !!scrubAxis());
  const reading = warm ? read() : windFields.of(`${heightKey()}|${t}|${keyOf(area)}`, read);
  /* A map-only redraw can reuse the reading without calling the live sampler, even after expiry. */
  const expires = valueOf(reading)?.expiresAtMs;
  return expires !== undefined && expires <= Date.now() ? blank('failed') : reading;
}
export function fieldAt(id: FieldId, t: number, area = viewArea(), warm = false): Reading<Field> {
  const read = () =>
    viewFeed().field(id, msOf(t), area.box, chosen(), area.step, !warm && !!scrubAxis() && id === activeField());
  return warm ? read() : fields.of(`${id}|${t}|${keyOf(area)}`, read);
}

type At<V> = (x: number, y: number) => V | null | undefined;
type WindAt = At<readonly [east: number, north: number]>;
type ValueAt = At<number>;
/* the same function for the same values, so a drawing of them can stay */
const speedOf = perObject((wind: WindAt): ValueAt => (x, y) => {
  const blow = wind(x, y);
  return blow && Math.hypot(...blow);
});
type AtSurface = Pick<WindField, 'isAtSurface'>;
/** The field of a layer. That of the wind speed also tells where it is the wind at the surface. */
export type LayerField = Field & AtSurface;
const speedField = perObject(({ at, ...rest }: WindField): LayerField => ({ ...rest, at: speedOf(at) }));
/** A field of the feed, XC reach, or the wind speed. */
type Values = 'speed' | 'xc' | FieldId;
/** Values at a full hour. The top of the lift is above the ground while altitudes are AGL. */
export function layerAt(id: Values, t: number, area = viewArea()): Reading<LayerField> {
  if (id === 'speed') return mapReading(windField(t, area), speedField);
  if (id === 'xc')
    return fields.of(`xc|${xcKey()}|${t}|${keyOf(area)}`, () =>
      viewFeed().xc(S.xc, msOf(t), area.box, chosen(), xcDayAt(t))
    );
  return fieldAt(resolved(id), t, area);
}
const resolved = (id: FieldId): FieldId => (id === 'top' && S.above ? 'rise' : id);
function activeField() {
  const id = shownLayer();
  return id && id !== 'speed' && id !== 'xc' && id !== 'ridge' ? resolved(id) : null;
}
/** Only the colour and drawn wind travel ahead of the thumb. A hidden read must never populate the visible draw memo. */
export function scrubReadings(t: number, warm: boolean): readonly Reading<Field | WindField>[] {
  const id = activeField();
  const readings: Reading<Field | WindField>[] = [];
  if (id) readings.push(fieldAt(id, t, viewArea(), warm));
  if (isWindShown()) readings.push(windField(t, windArea(), warm));
  return readings;
}
/** Wind and colour must fall back to the same selected hour if either blend is incomplete. */
export function scrubPair(t: number) {
  const start = Math.floor(t);
  const reads = scrubReadings(start, false);
  return t === start ? reads : reads.concat(scrubReadings(start + 1, false));
}
/** The scale of `vertical` stays the one of the last field while another hour loads, m/s. */
let strongest = 1;
/** The colours of a layer, and those for values below zero. */
export function scalesOf(
  id: Colour,
  isDark = isSurfaceDark()
): { readonly up: Scale; readonly down: Scale | null; readonly surface: Scale | null } {
  strongest = valueOf(layerReading(id))?.strongest ?? strongest;
  const { scale, below, atSurface } = LAYERS[id];
  return { up: scale(strongest, isDark), down: below?.(strongest) ?? null, surface: atSurface?.() ?? null };
}
/** The values of a layer at the current time, or why it has none. */
export const layerReading = (id: Colour): Reading<Field> => layerAt(id, id === 'xc' ? xcHour() : mapHour());
export const windReading = (t = mapHour()): WindReading => windField(t);
export const linesReading = (id: LineId, t = mapHour()): Reading<Lines> =>
  viewFeed().lines(id, fullHour(t), viewBox(), chosen());

/** Never round into the other hour's mask or surface flag before the midpoint. */
export function blendShare(fraction: number, steps: number): number {
  const rounded = Math.round(fraction * steps) / steps;
  return rounded === 0.5 && fraction < rounded ? fraction : rounded;
}
/** Steps between two hours. */
const STEPS = 50;
type Hourly<V> = (hour: number) => Reading<{ readonly at: At<V> } & AtSurface>;
/** During a drag ask for both endpoints immediately. A missing selection must never show the preceding hour. */
export function readPair<T>(hour: number, share: number, read: (hour: number) => Reading<T>) {
  const reading = read(hour);
  const from = valueOf(reading);
  const next = share && (from || S.scrub) ? read(hour + 1) : null;
  const to = next && valueOf(next);
  if (S.scrub && next && (!from || !to || scrubPair(mapMoment()).some(lackOf))) {
    const selected = Math.round(mapMoment());
    const at = selected === hour ? reading : next;
    // Wait for parts still loading. A part that failed leaves the rest drawn, as at rest.
    const lack = lackOf(at);
    const waiting = lack?.state === 'loading' || (lack?.state === 'blank' && lack.why === 'preparing');
    const shown = reading.state === 'blank' || waiting ? null : valueOf(at);
    return { hour: selected, from: shown, to: null };
  }
  return { hour, from, to };
}
/** The full hour before the current moment, and the share of the next one, in steps. */
function momentOf(): readonly [hour: number, share: number] {
  const t = mapMoment();
  const hour = Math.floor(t);
  return [hour, blendShare(t - hour, STEPS)];
}
/**
 * The values at the current moment, between those of two hours. Where one of them has none, or only one is the wind at the surface, the nearest
 * hour counts, as in the colours.
 */
function atMoment<K, V>(cache: Cache<K, At<V>>, key: K, read: Hourly<V>, blend: (a: V, b: V, share: number) => V) {
  const [hour, share] = momentOf();
  const { from, to } = readPair(hour, share, read);
  if (!from) return null;
  const between = (x: number, y: number) => {
    const now = from.at(x, y);
    if (!to) return now;
    const next = to.at(x, y);
    const isApart = !from.isAtSurface?.(x, y) !== !to.isAtSurface?.(x, y);
    if (now == null || next == null || isApart) return share < 0.5 ? now : next;
    return blend(now, next, share);
  };
  return cache.of(key, () => between, [from, to, share]);
}
/** Trails and barbs revisit a fixed set of points while the clock moves. Keep the exact vectors and their
 * surface flags together for each hour, only for this view and only as long as the feed holds the field. */
function sampled(field: WindField): WindField {
  type Sample = { wind: ReturnType<WindAt>; surface: boolean };
  const rows = new Map<number, Map<number, Sample>>();
  const sample = (x: number, y: number) => {
    let row = rows.get(y);
    if (!row) rows.set(y, (row = new Map()));
    let point = row.get(x);
    if (!point) {
      point = { wind: field.at(x, y), surface: !!field.isAtSurface?.(x, y) };
      row.set(x, point);
    }
    return point;
  };
  return { ...field, at: (x, y) => sample(x, y).wind, isAtSurface: (x, y) => sample(x, y).surface };
}
const samples = new Cache<'view', typeof sampled>(1);
const winds = new Cache<'now' | 'grid', WindAt>(2);
/** Wind at the current moment, m/s to the east and north. The same function for the same wind. */
export function windNow(stage?: Stage): WindAt | null {
  const grid =
    stage &&
    samples.of('view', () => perObject(sampled), [stage.view.k, ...stage.bounds(), stage.size.w, stage.size.h]);
  return atMoment(
    winds,
    grid ? 'grid' : 'now',
    hour => (grid ? mapReading(windField(hour), grid) : windField(hour)),
    (a, b, share) => [mix(a[0], b[0], share), mix(a[1], b[1], share)]
  );
}
const values = new Cache<Colour, ValueAt>(Object.keys(LAYERS).length);
/** The values of a layer at the current moment, SI units. The same function for the same values. */
export function valueReader(id: Colour): ValueAt | null {
  if (id === 'xc') return valueOf(layerAt('xc', xcHour()))?.at ?? null;
  if (id !== 'speed') return atMoment(values, id, hour => layerAt(id, hour), mix);
  const wind = windNow();
  return wind && speedOf(wind);
}
/** Where the wind of the map at the current moment is the one at the surface. */
export function surfaceNow(): (x: number, y: number) => boolean {
  const [hour, share] = momentOf();
  const { from, to } = readPair(hour, share, windReading);
  const wind = share >= 0.5 && to ? to : from;
  return wind?.isAtSurface ?? (() => S.map.height.kind === 'surface');
}
/** The speed of the wind of the map at a place, m/s, and whether it is the one at the surface. */
export interface MapWind {
  readonly speed: number | null;
  readonly isAtSurface: boolean;
}
/** The wind of the map at launches. At the surface they have their own, because that of the map is 10 m above the ground of the model. */
export function launchWinds(): (facts: Facts | null, at: Pos) => MapWind {
  const read = valueReader('speed');
  const isAtSurface = surfaceNow();
  return (facts, at) => {
    const isOwn = isAtSurface(...at);
    return { speed: (isOwn ? facts?.wind?.speed : read?.(...at)) ?? null, isAtSurface: isOwn };
  };
}
/** The value of a layer at a launch, as text: from its own forecast if the layer has one there, else from the map. */
export function textReader(id: Colour): (assessment: Assessment, spot: Spot) => string | null {
  const { at, step, format: fmt = step } = LAYERS[id];
  if (at) return at;
  if (id === 'speed') {
    const read = launchWinds();
    return ({ facts }, { at: pos }) => {
      const { speed } = read(facts, pos);
      return speed === null ? null : step(speed);
    };
  }
  const xc = id === 'xc' ? valueOf(layerAt('xc', xcHour())) : null;
  const read = id === 'xc' ? xc?.at : valueReader(id);
  return (_, { at: pos }) => {
    if (xc?.hazardAt?.(...pos)) return xcHazardText();
    const v = read?.(...pos);
    return v == null ? null : fmt(v);
  };
}
/* the last heights read, for a place whose own still load after a zoom or pan: they have no value outside their tiles */
let heldGround: Relief | undefined;
/** The ground at a place, m above the sea, in samples about a screen pixel apart; null while its heights load and at sea. */
export function groundAt(at: Pos): number | null {
  const metres = metresPerUnit(at[1]);
  const cell = Math.max(GROUND_CELL, metres / viewScale());
  heldGround = valueOf(viewFeed().relief(squareAround(at, cell / metres), cell)) ?? heldGround;
  return heldGround?.at(...at) || null;
}
