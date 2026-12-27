/** Samples of one hour at many places. Each place is requested once, together with as many others as the server accepts. */
import type { ApiClient, FrameSample } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import type { LatLon } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { lackOf, type Reading } from '../reading.ts';
import type { Pair } from './frames.ts';
import { DELAY_MS, type RequestCache } from './requests.ts';
import { nameOf, type LiveRun, type RunAtMoment, type Runs } from './runs/index.ts';
import { isExcluded } from './runs/reach.ts';

/** Greatest number of cached hours. */
const MAX = 30;

export type Samples = Pair<FrameSample>;
interface Wanted extends RunAtMoment {
  /** Places by their key. */
  readonly places: ReadonlyMap<string, LatLon>;
  /** What they are for. A newer request for the same replaces a waiting one. */
  readonly reader: string;
}
type Part = readonly (readonly [key: string, place: LatLon])[];
interface Sheet<V> {
  /** Changes when the entry was removed from the cache, so its data are requested again. */
  readonly id: number;
  readonly values: Map<string, V | null>;
}
export interface SheetReading<V> {
  /** Undefined while loading, null if there is none. */
  readonly at: (key: string) => V | null | undefined;
  /** The state of missing values. */
  readonly lack: Reading<never> | null;
}
interface SheetOptions<V> {
  readonly api: Pick<ApiClient, 'samples'>;
  readonly requests: RequestCache;
  readonly leaveOut: Runs['leaveOut'];
  /** Kind of the requests. */
  readonly kind: string;
  readonly layersFor: (run: LiveRun, keys: readonly string[]) => readonly LayerId[];
  readonly make: (samples: Samples, run: LiveRun, key: string) => V;
  /** After this time the places are shown without an answer that has not come, ms. */
  readonly lateMs?: number;
}
export function createSheets<V>({ api, requests, leaveOut, kind, layersFor, make, lateMs }: SheetOptions<V>) {
  const sheets = new Cache<string, Sheet<V>>(MAX);
  let made = 0;

  async function loadPart(
    { run, moment }: RunAtMoment,
    part: Part,
    layers: readonly LayerId[],
    signal: AbortSignal
  ): Promise<readonly (readonly [key: string, value: V | null])[]> {
    const ids = [moment.now.id, moment.next.id];
    const points = part.map(([, { lat, lon }]) => ({ lat, lon }));
    const answer = await api.samples(run.build, { points, frames: [...new Set(ids)], layers, signal });
    return answer.points.map(({ index, sample: { frames } }) => {
      const [key, place] = part[index]!;
      if (isExcluded(frames)) leaveOut(run, place);
      const [now, next] = ids.map(id => frames.find(frame => frame.id === id));
      return [key, now && next ? make({ now, next }, run, key) : null];
    });
  }
  /** In as many requests as the server needs. */
  async function load(at: RunAtMoment, open: Part, signal: AbortSignal) {
    const { run, moment } = at;
    const keys = open.map(([key]) => key);
    const layers = layersFor(run, keys);
    const values = layers.length * (moment.now.id === moment.next.id ? 1 : 2);
    const most = Math.floor(run.build.manifest.descriptors.maxSampleValues / values);
    const size = Math.min(MAX_SAMPLE_POINTS, Math.max(1, most));
    const parts = Array.from({ length: Math.ceil(open.length / size) }, (_, i) =>
      loadPart(at, open.slice(i * size, (i + 1) * size), layers, signal)
    );
    return (await Promise.all(parts)).flat();
  }

  return ({ places, reader, ...at }: Wanted): SheetReading<V> => {
    const name = nameOf(at);
    const { id, values } = sheets.of(name, () => ({ id: ++made, values: new Map() }));
    const valueAt: SheetReading<V>['at'] = key => values.get(key);
    const open = [...places].filter(([key]) => !values.has(key));
    if (!open.length) return { at: valueAt, lack: null };
    const answer = requests.read<'late' | 'complete'>(
      kind,
      `${name}|${id}|${open.map(([key]) => key).join(' ')}`,
      async (signal, publish) => {
        const late = lateMs === undefined ? undefined : setTimeout(() => publish('late'), lateMs);
        try {
          for (const [key, value] of await load(at, open, signal)) values.set(key, value);
        } finally {
          clearTimeout(late);
        }
        return 'complete';
      },
      { max: MAX, wait: { ms: DELAY_MS, for: reader } }
    );
    return { at: answer.state === 'loading' ? valueAt : key => valueAt(key) ?? null, lack: lackOf(answer) };
  };
}
