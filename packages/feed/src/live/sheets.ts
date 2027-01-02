/** Samples of one hour at many places, in small requests. A place that has loaded, or is being loaded, is not requested again. */
import type { ApiClient, FrameSample, RequestDemand } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { LatLon } from '@av/pilot';
import { Cache } from '@av/air/cache';
import { lackOf, LOADING, worstLack, type Reading } from '../reading.ts';
import type { Pair } from './frames.ts';
import { demandFor } from './point.ts';
import { DELAY_MS, type RequestCache } from './requests.ts';
import { nameOf, type LiveRun, type RunAtMoment, type Runs } from './runs/index.ts';
import { isExcluded } from './runs/reach.ts';

/** Greatest number of cached hours, and of cached requests. */
const MAX = 30;
/** Simultaneous requests. */
const AT_ONCE = 16;
/** Places in a request, more only if there are many. The server reads 8 parts of its files at once for each request, so few are faster. */
const PLACES = 4;
/** Look-ahead can wait for a larger answer and leave more connections for the view. */
const AHEAD_PLACES = 12;

export type Samples = Pair<FrameSample>;
type Places = readonly (readonly [key: string, place: LatLon])[];
interface Wanted extends RunAtMoment {
  /** Places by their key. */
  readonly places: ReadonlyMap<string, LatLon>;
}
interface Sheet<V> {
  /** Changes when the entry was removed from the cache, so its data are requested again. */
  readonly id: number;
  readonly values: Map<string, V | null>;
  /** The requests for its other places. */
  parts: readonly Places[];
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
const keysOf = (places: Places): readonly string[] => places.map(([key]) => key);

export function createSheets<V>({ api, requests, leaveOut, kind, layersFor, make, lateMs }: SheetOptions<V>) {
  const sheets = new Cache<string, Sheet<V>>(MAX);
  let made = 0;

  /** Loads the values of some places into their sheet. */
  async function load(
    { run, moment }: RunAtMoment,
    part: Places,
    { values }: Sheet<V>,
    signal: AbortSignal,
    priority: RequestDemand
  ) {
    const ids = [moment.now.id, moment.next.id];
    const points = part.map(([, { lat, lon }]) => ({ lat, lon }));
    const layers = layersFor(run, keysOf(part));
    const answer = await api.samples(run.build, {
      points,
      frames: [...new Set(ids)],
      layers,
      signal,
      priority
    });
    signal.throwIfAborted();
    for (const { index, sample } of answer.points) {
      const { frames } = sample;
      const [key, place] = part[index]!;
      if (isExcluded(frames)) leaveOut(run, place);
      const [now, next] = ids.map(id => frames.find(frame => frame.id === id));
      values.set(key, now && next ? make({ now, next }, run, key) : null);
    }
  }
  /** More places in each request if there are many, up to the limit of the server. */
  function sizeFor({ run, moment }: RunAtMoment, open: Places): number {
    const values = layersFor(run, keysOf(open)).length * (moment.now.id === moment.next.id ? 1 : 2);
    const most = Math.max(1, Math.floor(run.build.manifest.descriptors.maxSampleValues / values));
    return Math.min(most, Math.max(requests.batchHours ? AHEAD_PLACES : PLACES, Math.ceil(open.length / AT_ONCE)));
  }
  /** Keeps the requests that still have a place without a value, and adds some for the places that no request has. */
  function plan(at: RunAtMoment, { parts, values }: Sheet<V>, places: Wanted['places']): readonly Places[] {
    const isOpen = (key: string): boolean => places.has(key) && !values.has(key);
    const kept = parts.filter(part => keysOf(part).some(isOpen));
    const asked = new Set(kept.flatMap(keysOf));
    const open = [...places].filter(([key]) => isOpen(key) && !asked.has(key));
    const size = open.length ? sizeFor(at, open) : 1;
    const added = Array.from({ length: Math.ceil(open.length / size) }, (_, i) => open.slice(i * size, (i + 1) * size));
    return [...kept, ...added];
  }
  return ({ places, ...at }: Wanted): SheetReading<V> => {
    const name = nameOf(at);
    /* Passing cold hours in a scrub must not evict the sheets of the return trip. */
    if (requests.isPeeking && !sheets.get(name)) return { at: () => undefined, lack: LOADING };
    const sheet = sheets.of(name, () => ({ id: ++made, values: new Map<string, V | null>(), parts: [] }));
    const { id, values } = sheet;
    sheet.parts = plan(at, sheet, places);
    const waiting = new Set<string>();
    const lacks = sheet.parts.map(part => {
      const answer = requests.read<'late' | 'complete'>(
        kind,
        `${name}|${id}|${keysOf(part).join(' ')}`,
        async (signal, publish, _before, visible, onPromote) => {
          const late = lateMs === undefined ? undefined : setTimeout(() => publish('late'), lateMs);
          try {
            await load(at, part, sheet, signal, demandFor(visible(), onPromote));
          } finally {
            clearTimeout(late);
          }
          return 'complete';
        },
        { max: MAX, atOnce: AT_ONCE, wait: DELAY_MS }
      );
      if (answer.state === 'loading') for (const key of keysOf(part)) waiting.add(key);
      return lackOf(answer);
    });
    return {
      at: key => values.get(key) ?? (values.has(key) || !waiting.has(key) ? null : undefined),
      lack: worstLack(lacks)
    };
  };
}
