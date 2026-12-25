/** Data for the marks of the map that the tiles do not have: the hazard checks of the forecast, visibility, and middle clouds. */
import type { ApiClient, FrameSample } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import type { LatLon } from '@av/pilot';
import type { Hour } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { cellOf } from '../cells.ts';
import type { RequestCache } from '../requests.ts';
import { checksIn } from '../risks.ts';
import type { Runs } from '../runs/index.ts';
import { isExcluded } from '../runs/reach.ts';
import type { MapFrame } from './source.ts';

export interface Checked extends Pick<Hour, 'risks' | 'sight' | 'stars'> {
  /** Share of the sky, 0 to 1. */
  readonly mid: number | null;
}
const RATING_LAYERS: readonly LayerId[] = [
  'star-rating',
  'star-rating-reason',
  'wind-gust-10m',
  'precip-rate',
  'storm-level'
];
const OTHER_LAYERS: readonly LayerId[] = ['visibility', 'cloud-cover-mid'];
/** Greatest number of cached hours, and delay before a request while the time is dragged, ms. */
const MAX = 30;
const DELAY_MS = 90;
/** Undefined while loading, null if it was not checked. */
interface ChecksAt {
  readonly of: (place: LatLon) => Checked | null | undefined;
  /** A new object whenever data are added. */
  readonly since: object;
}
type Cells = Map<string, Checked | null>;
/** The data of one hour of a run. */
interface HourChecks {
  /** Changes when the entry was removed from the cache, so its data are requested again. */
  readonly id: number;
  readonly cells: Cells;
  since: object;
}
function checkedIn({ run: { build }, moment }: MapFrame, frames: readonly FrameSample[]): Checked | null {
  const [now, next] = [moment.now, moment.next].map(({ id }) => frames.find(frame => frame.id === id));
  if (!now || !next) return null;
  const read = (layer: LayerId): number | null => {
    const cell = now.layers[layer];
    return cell?.status === 'valid' ? cell.value : null;
  };
  const mid = read('cloud-cover-mid');
  const { risks, stars } = checksIn({ now, next }, build);
  return {
    risks,
    stars,
    sight: read('visibility'),
    mid: mid === null ? null : mid / 100
  };
}

/** Launches in the same cell of the model share an answer. One request loads all missing cells. */
export function createChecks(api: Pick<ApiClient, 'samples'>, requests: RequestCache, leaveOut: Runs['leaveOut']) {
  const sheets = new Cache<string, HourChecks>(MAX);
  let made = 0;
  const sheetOf = (about: string): HourChecks => sheets.of(about, () => ({ id: ++made, cells: new Map(), since: {} }));
  const load = async (
    frame: MapFrame,
    layers: readonly LayerId[],
    open: readonly (readonly [cell: string, place: LatLon])[],
    signal: AbortSignal
  ): Promise<Cells> => {
    const { run, moment } = frame;
    const frames = [...new Set([moment.now.id, moment.next.id])];
    const { maxSampleValues } = run.build.manifest.descriptors;
    const max = Math.floor(maxSampleValues / (layers.length * frames.length));
    const perRequest = Math.min(MAX_SAMPLE_POINTS, Math.max(1, max));
    const found: Cells = new Map();
    const part = async (_: unknown, i: number): Promise<void> => {
      const asked = open.slice(i * perRequest, (i + 1) * perRequest);
      const points = asked.map(([, { lat, lon }]) => ({ lat, lon }));
      const answer = await api.samples(run.build, { points, frames, layers, signal });
      for (const { index, sample } of answer.points) {
        const [cell, place] = asked[index]!;
        if (isExcluded(sample.frames)) leaveOut(run, place);
        found.set(cell, checkedIn(frame, sample.frames));
      }
    };
    await Promise.all(Array.from({ length: Math.ceil(open.length / perRequest) }, part));
    return found;
  };
  /** `area` is the part of the map that the places are in. */
  return (frame: MapFrame, places: readonly LatLon[], area: string): ChecksAt => {
    const { build, isStored } = frame.run;
    const isServed = (layer: LayerId): boolean => build.manifest.layers.includes(layer);
    const layers = [...(isServed('star-rating-reason') ? RATING_LAYERS : []), ...OTHER_LAYERS].filter(isServed);
    /* the phone does not have them, and the server does not answer */
    if (!layers.length || isStored) return { of: () => null, since: build };
    const sheet = sheetOf(frame.name);
    const of: ChecksAt['of'] = place => {
      const cell = cellOf(build, place);
      return cell === null ? null : sheet.cells.get(cell);
    };
    const open = new Map<string, LatLon>();
    for (const place of places) {
      const cell = cellOf(build, place);
      if (cell !== null && !sheet.cells.has(cell)) open.set(cell, place);
    }
    if (!open.size) return { of, since: sheet.since };
    const answer = requests.read(
      'checks',
      `${frame.name}|${sheet.id}|${[...open.keys()].join(' ')}`,
      async signal => {
        for (const [cell, checked] of await load(frame, layers, [...open], signal)) sheet.cells.set(cell, checked);
        sheet.since = {};
        return true;
      },
      { max: MAX, wait: { ms: DELAY_MS, for: area } }
    );
    /* without an answer the marks are shown with a dashed edge */
    if (answer.state === 'blank') return { of: place => of(place) ?? null, since: answer };
    return { of, since: sheet.since };
  };
}
export type Checks = ReturnType<typeof createChecks>;
