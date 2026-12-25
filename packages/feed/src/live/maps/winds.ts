/** The wind at a height over a view. */
import type { WindDataSource } from '@av/client/wind';
import { WIND_HEIGHTS, WIND_MSL_HEIGHTS } from '@av/contracts/wind-data';
import { latLon, type Box } from '@av/pilot';
import { mix } from '@av/sky/math';
import type { Choice, WindField, WindHeight } from '../../feed.ts';
import { blank, type Reading } from '../../reading.ts';
import type { MapSource } from './source.ts';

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
/** Interpolates between two winds. */
export const between = (a: Wind, b: Wind, share: number): Wind => [mix(a[0], b[0], share), mix(a[1], b[1], share)];

/** Height above the ground that is used as launch height on the map, m. */
export const LAUNCH_AGL = 100;
/** The two served heights around a height, and the position between them, 0 to 1. */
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
/** The wind between two heights. If one of them has no value, the closer one is used alone. */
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
export function windAtHeight(
  maps: MapSource,
  height: WindHeight,
  ms: number,
  box: Box,
  choice: Choice
): Reading<WindField> {
  const seen = maps.viewAt(box, ms, choice);
  if (seen.state !== 'ready') return seen;
  const { view, frame } = seen.value;
  const { low, high, share, datum } = heightsOf(height);
  return maps.read<WindField>({
    kind: 'wind',
    key: `${frame.name}|${datum}${low}-${high}*${share.toFixed(3)}`,
    view,
    load: async (signal, hold) => {
      const source = maps.winds(hold);
      const { build } = frame.run;
      const request = { build, frame: frame.moment.now.id, bounds: view.bounds, height: low, reference: datum, signal };
      if ((await source.load(request)) !== 'ready') return blank('failed');
      if (high !== null) await source.loadHeight(high, signal, false, datum);
      return mixed(windReader(source, low, datum), high === null ? null : windReader(source, high, datum), share);
    },
    max: 10,
    repeat: () => windAtHeight(maps, height, ms, box, choice)
  });
}
