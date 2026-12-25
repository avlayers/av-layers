/** The wind at a height over the whole view. */
import type { WindDataSource } from '@av/client/wind';
import { WIND_HEIGHTS, WIND_MSL_HEIGHTS } from '@av/contracts/wind-data';
import { latLon, type Box } from '@av/pilot';
import { mix } from '@av/sky/math';
import type { Choice, WindField, WindHeight } from '../../feed.ts';
import { blank, type Reading } from '../../reading.ts';
import type { Door } from './door.ts';

export type Wind = readonly [east: number, north: number];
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
/** The wind some way from one to another. */
export const between = (a: Wind, b: Wind, share: number): Wind => [mix(a[0], b[0], share), mix(a[1], b[1], share)];

/** Metres over the ground that stand for the wind at launch height on the whole map. */
export const LAUNCH_AGL = 100;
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
  return door.ask<WindField>({
    kind: 'wind',
    about: `${shot.name}|${datum}${low}-${high}*${share.toFixed(3)}`,
    view,
    load: async (signal, hold) => {
      const source = door.wind(hold);
      const { build } = shot.run;
      const request = { build, frame: shot.moment.now.id, bounds: view.bounds, height: low, reference: datum, signal };
      if ((await source.load(request)) !== 'ready') return blank('failed');
      if (high !== null) await source.loadHeight(high, signal, false, datum);
      return mixed(windReader(source, low, datum), high === null ? null : windReader(source, high, datum), share);
    },
    most: 10,
    again: () => windAtHeight(door, height, ms, box, choice)
  });
}
