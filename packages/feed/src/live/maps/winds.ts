/** The wind at a height over the whole view, and the air it pushes up the slopes. */
import type { WindDataSource } from '@av/client/wind';
import { WIND_HEIGHTS, WIND_MSL_HEIGHTS } from '@av/contracts/wind-data';
import { latLon, metresPerUnit, type Box, type Relief } from '@av/pilot';
import { mix } from '@av/sky/math';
import type { Choice, Field, WindField, WindHeight } from '../../feed.ts';
import { blank, mapReading, type Reading } from '../../reading.ts';
import type { Door, Look } from './door.ts';

type Wind = readonly [east: number, north: number];
export type WindReader = (lat: number, lon: number) => Wind | null;
type Height = Parameters<WindDataSource['field']>[0];
type Datum = 'agl' | 'msl';

export function windReader(source: WindDataSource, height: Height, datum: Datum = 'agl'): WindReader {
  const field = source.field(height, datum);
  return (lat, lon) => {
    const { u, v } = field.sample(lat, lon);
    return u === null || v === null ? null : [u, v];
  };
}
const between = (a: Wind, b: Wind, share: number): Wind => [mix(a[0], b[0], share), mix(a[1], b[1], share)];

/** Loads winds and makes something of them. What is made keeps the source until it is dropped. */
interface Held<T> {
  readonly source: WindDataSource;
  readonly value: T;
}
async function holding<T>(
  source: WindDataSource,
  load: () => Promise<boolean>,
  make: () => T
): Promise<Held<T> | Reading<never>> {
  try {
    if (await load()) return { source, value: make() };
  } catch (error) {
    source.dispose();
    throw error;
  }
  source.dispose();
  return blank('failed');
}
const drop = ({ source }: Held<unknown>): void => source.dispose();
const valueIn = <T>(answer: Reading<Held<T>>): Reading<T> => mapReading(answer, ({ value }) => value);

/** Metres over the ground that stand for the wind at launch height on the whole map. */
const LAUNCH_AGL = 100;
/** The two served heights around the one that is asked for, and how far it lies from the first to the second. */
interface Heights {
  readonly low: Height;
  readonly high: number | null;
  readonly share: number;
  readonly datum: Datum;
}
function heightsFor(metres: number, served: readonly number[], datum: Datum): Heights {
  const i = served.findIndex(height => height >= metres);
  const exact = i <= 0 || served[i] === metres;
  if (exact) return { low: served.at(i)!, high: null, share: 0, datum };
  const [low, high] = [served[i - 1]!, served[i]!];
  return { low, high, share: (metres - low) / (high - low), datum };
}
function heightsOf(height: WindHeight): Heights {
  if (height.kind === 'sea') return heightsFor(height.metres, WIND_MSL_HEIGHTS, 'msl');
  if (height.kind === 'ground') return heightsFor(height.metres, WIND_HEIGHTS, 'agl');
  return { low: height.kind === 'top' ? 'lift' : LAUNCH_AGL, high: null, share: 0, datum: 'agl' };
}
/** A wind between two heights; where one of them says nothing the closer one speaks alone. */
function mixed(below: WindReader, above: WindReader | null, share: number): WindField {
  return {
    at(x, y) {
      const { lat, lon } = latLon([x, y]);
      const a = below(lat, lon);
      if (!above) return a;
      const b = above(lat, lon);
      if (a && b) return between(a, b, share);
      return share > 0.5 ? b : a;
    }
  };
}
export function windAtHeight(door: Door, height: WindHeight, ms: number, box: Box, choice: Choice): Reading<WindField> {
  const seen = door.look(box, ms, choice);
  if (seen.state !== 'ready') return seen;
  const { view, shot } = seen.value;
  const { low, high, share, datum } = heightsOf(height);
  return valueIn(
    door.ask<Held<WindField>>({
      kind: 'wind',
      about: `${shot.name}|${datum}${low}-${high}*${share.toFixed(3)}`,
      view,
      load: signal => {
        const source = door.wind();
        const { build } = shot.run;
        return holding(
          source,
          async () => {
            const request = { build, frame: shot.frame, bounds: view.bounds, height: low, reference: datum, signal };
            if ((await source.load(request)) !== 'ready') return false;
            if (high !== null) await source.loadHeight(high, signal, false, datum);
            return true;
          },
          () => mixed(windReader(source, low, datum), high === null ? null : windReader(source, high, datum), share)
        );
      },
      drop,
      most: 10,
      again: () => windAtHeight(door, height, ms, box, choice)
    })
  );
}

/** Slope lift is made by the wind 50 m up, between the 10 m and the 100 m wind on a logarithmic scale. */
const AT_50M = Math.log(5) / Math.log(10);
/** A glider's sink, m/s, and the grade of a face from which on it breaks the flow, so its lift counts no higher. */
const SINK = 1;
const STEEP = 0.85;
/** The strongest sink that is told apart, m/s. */
const DOWN = -3;
/** Fall of the land towards the east and the north, metres per metre, over `cell` metres each way. */
function gradeAt(land: Relief, x: number, y: number, cell: number): Wind | null {
  const metres = metresPerUnit(y);
  const step = Math.max(1, cell / metres);
  const west = land.at(x - step, y);
  const east = land.at(x + step, y);
  const north = land.at(x, y - step);
  const south = land.at(x, y + step);
  if (west === null || east === null || north === null || south === null) return null;
  return [(east - west) / (2 * step * metres), (north - south) / (2 * step * metres)];
}
const ridgeField = (low: WindReader, high: WindReader, land: Relief, cell: number): Field => ({
  at(x, y) {
    const { lat, lon } = latLon([x, y]);
    const [a, b, grade] = [low(lat, lon), high(lat, lon), gradeAt(land, x, y, cell)];
    if (!a || !b || !grade) return null;
    const [east, north] = between(a, b, AT_50M);
    const rise = east * grade[0] + north * grade[1];
    if (rise <= 0) return Math.max(DOWN, rise);
    return rise * Math.min(1, STEEP / Math.hypot(...grade)) - SINK;
  }
});
/** Air pushed up a slope: the wind 50 m over the ground against the fall of the land, less a glider's own sink. */
export function ridgeAt(
  door: Door,
  relief: (view: Box, cell: number) => Reading<Relief>,
  ms: number,
  box: Box,
  choice: Choice
): Reading<Field> {
  const seen = door.look(box, ms, choice);
  if (seen.state !== 'ready') return seen;
  const { view, shot }: Look = seen.value;
  const cell = Math.max(90, view.metresPerPixel * 2);
  const land = relief(view.box, cell);
  if (land.state !== 'ready') return land;
  return valueIn(
    door.ask<Held<Field>>({
      kind: 'ridge',
      about: shot.name,
      view,
      load: signal => {
        const source = door.wind();
        const { build } = shot.run;
        return holding(
          source,
          async () => {
            const request = { build, frame: shot.frame, bounds: view.bounds, height: 'surface' as const, signal };
            if ((await source.load(request)) !== 'ready') return false;
            await source.loadHeights([LAUNCH_AGL], signal);
            return true;
          },
          () => ridgeField(windReader(source, 'surface'), windReader(source, LAUNCH_AGL), land.value, cell)
        );
      },
      drop,
      most: 6,
      again: () => ridgeAt(door, relief, ms, box, choice)
    })
  );
}
