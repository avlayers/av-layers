/** A vertical section along a line, from a model that is fine enough for mountain waves and has a vertical wind. */
import { distance, latLon, type LatLon, type Pos } from '@av/pilot';
import type { Clock } from '../clock.ts';
import type { AirColumn, Choice } from '../feed.ts';
import { lackOf, unserved, type Blank, type Reading } from '../reading.ts';
import { DELAY_MS, type RequestCache } from './requests.ts';
import { nameOf, runsWith, type LiveRun, type Runs } from './runs/index.ts';

type Transect = typeof import('@av/client/transect');
type Column = Awaited<ReturnType<Transect['fetchTransect']>>['columns'][number];
interface CutOptions {
  readonly requests: RequestCache;
  readonly runs: Runs;
  readonly clockOf: (place: LatLon) => Clock;
  readonly server: Parameters<Transect['fetchTransect']>[0];
}
/** Coarsest grid that resolves a mountain wave, km. */
const WAVE_KM = 3.5;
/** Shortest line, m. */
const SHORTEST_M = 1000;
const COLUMNS = 48;
const showsWaves = ({ gridKm, build }: LiveRun): boolean => gridKm <= WAVE_KM && build.manifest.layers.includes('bl-w');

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
  const { requests, runs, clockOf, server } = options;
  const place = latLon(from);
  const chain = runs.chain(place, choice);
  if (chain.state !== 'ready') return chain;
  if (distance(from, to) < SHORTEST_M) return unserved('wave');
  const all = runsWith(chain.value, ms, clockOf(place));
  /* a model that the pilot chose is not replaced by another one */
  const isChosen = all[0]?.run.model === choice.model;
  const at = (isChosen ? all.slice(0, 1) : all).find(({ run }) => showsWaves(run));
  if (!at) return (!isChosen && lackOf(chain)) || unserved('wave');
  const points = [place, latLon(to)];
  const load = async (signal: AbortSignal): Promise<readonly AirColumn[] | Blank> => {
    const { fetchTransect } = await import('@av/client/transect');
    const frame = at.moment.now.id;
    const { columns } = await fetchTransect(server, at.run.build, { points, frame, columns: COLUMNS, signal });
    const cut = columns.map(columnFrom);
    return cut.some(({ rise }) => rise.some(one => one !== null)) ? cut : unserved('wave');
  };
  return requests.read(
    'cut',
    `${nameOf(at)}|${points.map(({ lat, lon }) => `${lat.toFixed(4)},${lon.toFixed(4)}`).join(';')}`,
    load,
    { max: 12, wait: DELAY_MS, repeat: () => sectionBetween(options, from, to, ms, choice) }
  );
}
