/** A cut through the air along a line, out of a model that is fine enough to hold a mountain wave. */
import type { PinnedBuild } from '@av/client';
import { distance, latLon, type LatLon, type Pos } from '@av/pilot';
import type { AirColumn, Choice } from '../feed.ts';
import { LOADING, unserved, type Reading } from '../reading.ts';
import type { Asks } from './asks.ts';
import type { Maps } from './maps/index.ts';
import type { Runs } from './runs.ts';

type Transect = typeof import('@av/client/transect');
type Column = Awaited<ReturnType<Transect['fetchTransect']>>['columns'][number];
export interface CutOptions {
  readonly asks: Asks;
  readonly runs: Runs;
  /** null while the part that reads maps loads. */
  readonly maps: Maps | null;
  /** Epoch ms of an hour at a place. */
  readonly msAt: (place: LatLon, t: number) => number;
  readonly server: Parameters<Transect['fetchTransect']>[0];
}
/** The coarsest grid that can hold a wave, km. */
const WAVE_KM = 3.5;
/** The shortest line that says anything, m. */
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
export function cutBetween(
  { asks, runs, maps, msAt, server }: CutOptions,
  from: Pos,
  to: Pos,
  t: number,
  choice: Choice
): Reading<readonly AirColumn[]> {
  const place = latLon(from);
  const chain = runs.chain(place, choice);
  if (chain.state !== 'ready') return chain;
  const run = chain.value.find(({ gridKm, end }) => gridKm <= WAVE_KM && end >= msAt(place, t));
  if (!run || distance(from, to) < SHORTEST_M) return unserved('wave');
  const shot = maps?.shotAt(place, t, { ...choice, model: run.model }) ?? LOADING;
  if (shot.state !== 'ready') return shot;
  const { frame, name } = shot.value;
  const points = [place, latLon(to)];
  const load = async (signal: AbortSignal, build: PinnedBuild): Promise<readonly AirColumn[]> => {
    const { fetchTransect } = await import('@av/client/transect');
    const { columns } = await fetchTransect(server, build, { points, frame, columns: COLUMNS, signal });
    return columns.map(columnFrom);
  };
  return asks.ask(
    'cut',
    `${name}|${points.map(({ lat, lon }) => `${lat.toFixed(4)},${lon.toFixed(4)}`).join(';')}`,
    signal => load(signal, run.build),
    { most: 12, wait: 120 }
  );
}
