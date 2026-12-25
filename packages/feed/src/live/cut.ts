/** A vertical section along a line, from a model that is fine enough for mountain waves. */
import type { PinnedBuild } from '@av/client';
import { distance, latLon, type Pos } from '@av/pilot';
import type { AirColumn, Choice } from '../feed.ts';
import { LOADING, unserved, type Reading } from '../reading.ts';
import type { Maps } from './maps/index.ts';
import type { RequestCache } from './requests.ts';
import type { Runs } from './runs/index.ts';

type Transect = typeof import('@av/client/transect');
type Column = Awaited<ReturnType<Transect['fetchTransect']>>['columns'][number];
interface CutOptions {
  readonly requests: RequestCache;
  readonly runs: Runs;
  /** Null while the code for map tiles is loading. */
  readonly maps: Maps | null;
  readonly server: Parameters<Transect['fetchTransect']>[0];
}
/** Coarsest grid that resolves a mountain wave, km. */
const WAVE_KM = 3.5;
/** Shortest line, m. */
const SHORTEST_M = 1000;
const COLUMNS = 48;

/** Values from the ground up. */
function columnFrom({ distanceM, terrainM, z, w, uAlong, rh }: Column): AirColumn {
  const order = z.flatMap((height, i) => (height === null ? [] : [{ height, i }])).sort((a, b) => a.height - b.height);
  const pick = (values: readonly (number | null)[]) => order.map(({ i }) => values[i] ?? null);
  return {
    metres: distanceM,
    ground: terrainM,
    z: order.map(({ height }) => height),
    rise: pick(w),
    along: pick(uAlong),
    humidity: pick(rh)
  };
}
export function sectionBetween(
  options: CutOptions,
  from: Pos,
  to: Pos,
  ms: number,
  choice: Choice
): Reading<readonly AirColumn[]> {
  const { requests, runs, maps, server } = options;
  const place = latLon(from);
  const chain = runs.chain(place, choice);
  if (chain.state !== 'ready') return chain;
  const run = chain.value.find(({ gridKm, end }) => gridKm <= WAVE_KM && end >= ms);
  if (!run || distance(from, to) < SHORTEST_M) return unserved('wave');
  const frame = maps?.frameAt(place, ms, { ...choice, model: run.model }) ?? LOADING;
  if (frame.state !== 'ready') return frame;
  const { moment, name } = frame.value;
  const points = [place, latLon(to)];
  const load = async (signal: AbortSignal, build: PinnedBuild): Promise<readonly AirColumn[]> => {
    const { fetchTransect } = await import('@av/client/transect');
    const { columns } = await fetchTransect(server, build, { points, frame: moment.now.id, columns: COLUMNS, signal });
    return columns.map(columnFrom);
  };
  return requests.read(
    'cut',
    `${name}|${points.map(({ lat, lon }) => `${lat.toFixed(4)},${lon.toFixed(4)}`).join(';')}`,
    signal => load(signal, run.build),
    { max: 12, wait: { ms: 120, for: 'route' }, repeat: () => sectionBetween(options, from, to, ms, choice) }
  );
}
