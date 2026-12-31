/** The source of the map for one hour, with the same air at every place. For tests with fake timers. */
import { vi } from 'vitest';
import { WindDataCache, type ApiClient, type FieldMosaic, type LiftMosaic } from '@av/client';
import type { WindDataSource } from '@av/client/wind';
import type { Grid } from '@av/contracts/geometry';
import { LAYERS, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { publishedReduction } from '@av/contracts/sample-reduction';
import { encodeLift } from '@av/contracts/wind-data';
import { clockAt } from '../src/clock.ts';
import { createMapSource, type MapSource, type MapView } from '../src/live/maps/source.ts';
import type { Wind } from '../src/live/maps/winds.ts';
import { RequestCache } from '../src/live/requests.ts';
import type { Runs } from '../src/live/runs/index.ts';
import { viewOf } from '../src/live/view.ts';
import { ready, unserved, type Reading } from '../src/reading.ts';

/** The grid of the model: cells of half a degree over the Alps. */
const GRID = {
  kind: 'regular-latlon',
  lon0: 6,
  lat0: 48.5,
  dx: 0.5,
  dy: -0.5,
  width: 21,
  height: 9,
  earthRadiusM: 6_371_229,
  wrapLongitude: false
} as const;
const SURFACES = [
  { kind: 'native', grid: GRID },
  { kind: 'fine', grid: GRID }
];
type LatLonGrid = Readonly<Record<'width' | 'height' | 'lat0' | 'lon0' | 'dx' | 'dy', number>>;
/** A layer on `grid` whose value at each cell is `valueAt(lat, lon)`, stored in tenths. */
export function varying(valueAt: (lat: number, lon: number) => number, grid: LatLonGrid = GRID): FieldMosaic {
  const { width, height, lat0, lon0, dx, dy } = grid;
  return {
    ...evenly(0),
    width,
    height,
    flags: new Uint8Array(width * height).fill(STATUS_VALID),
    scale: 10,
    values: Uint16Array.from({ length: width * height }, (_, i) =>
      Math.round(valueAt(lat0 + dy * Math.floor(i / width), lon0 + dx * (i % width)) * 10)
    )
  };
}
/** A layer with the same value everywhere, and its extra bits. */
export function evenly(value: number, spare = 0): FieldMosaic {
  const { width, height } = GRID;
  return {
    ...{ buildId: 'build', frame: 'f012', layer: 'any', bytes: 0, release() {} },
    ...{ stride: 1, originX: 0, originY: 0, width, height, scale: 1, offset: 0 },
    values: new Uint16Array(width * height).fill(value),
    flags: new Uint8Array(width * height).fill(STATUS_VALID | spare)
  };
}

/** The same usable lift everywhere: its top above the sea and above the ground, m. */
export function evenLift(top: number, depth: number, status = STATUS_VALID): LiftMosaic {
  const { values, flags, ...box } = evenly(encodeLift(top));
  const flagged = flags.fill(status);
  return { ...box, msl: values, mslFlags: flagged, agl: values.map(() => encodeLift(depth)), aglFlags: flagged };
}

type Height = number | 'surface' | 'lift';
interface Air {
  /** The wind by height and its reference: null below the ground, undefined without a value. */
  readonly wind?: (height: Height, datum: string) => Wind | null | undefined;
  /** The grid of the tiles of `layers`, if not the Alps. */
  readonly grid?: Grid;
  /** Layers of the run and their tiles: an error is the response of the server, null a run that has no tiles of the layer. */
  readonly layers?: Readonly<Record<string, FieldMosaic | Error | null>>;
  readonly lift?: LiftMosaic | null;
  /** Descriptors of layers. */
  readonly descriptors?: object;
  /** Values of layers at single points. */
  readonly samples?: ApiClient['samples'];
  /** Height of the ground, m. */
  readonly ground?: number;
  /** Response for a request of winds. */
  readonly state?: string;
  /** The moment, epoch ms. */
  readonly at?: number;
  /** Number of tiles that neither the server nor the phone had. */
  readonly missedTiles?: (() => number) | undefined;
}
const NOON = { id: 'f012', shown: true };
/** A frame of a build with these layers. */
function frameOf(at: number, { layers = {}, descriptors = {} }: Air): MapView['frame'] {
  const hour = { ...NOON, at };
  const manifest = {
    surfaces: SURFACES,
    layers: ['usable-lift-msl', 'usable-lift-agl', ...Object.keys(layers)],
    descriptors: { layers: descriptors }
  };
  const run = { build: { manifest } };
  return {
    name: 'noon',
    moment: { now: hour, next: hour },
    at,
    run
  } as unknown as MapView['frame'];
}
export function mapSourceWith(air: Air) {
  const {
    wind = () => undefined,
    layers = {},
    lift = null,
    samples,
    ground,
    state = 'ready',
    at = 0,
    missedTiles = () => 0
  } = air;
  const requests = new RequestCache();
  const maps = createMapSource({
    api: { samples } as unknown as ApiClient,
    requests,
    runs: {} as Runs,
    clockOf: () => clockAt('Europe/Vienna', at),
    source: { baseUrl: 'https://api.test', cache: new WindDataCache() },
    missedTiles
  });
  /** Numbers of requests and releases, and the heights that were added to a request. */
  const held = { taken: 0, back: 0 };
  const loadHeight = vi.fn<WindDataSource['loadHeight']>(async () => {});
  const source = {
    load: async () => state,
    loadHeight,
    loadHeights: async () => true,
    warmTerrain: async () => {},
    groundAt: () => ground ?? null,
    sample(_lat: number, _lon: number, height: Height) {
      const [u, v] = wind(height, 'agl') ?? [null, null];
      return { status: u === null ? 'unavailable' : 'valid', u, v };
    },
    field: (height: Height, datum = 'agl') => ({
      sample() {
        const blows = wind(height, datum);
        const [u, v] = blows ?? [null, null];
        const none = blows === null ? STATUS_NO_LIFT : STATUS_UNAVAILABLE;
        return { status: blows ? STATUS_VALID : none, u, v };
      }
    })
  } as unknown as WindDataSource;
  const take = <T>(value: T, hold: (release: () => void) => void): T => {
    held.taken++;
    hold(() => held.back++);
    return value;
  };
  const frame = frameOf(at, air);
  const own: MapSource = {
    ...maps,
    viewAt: (box, _ms, _choice, layer) =>
      !layer || frame.run.build.manifest.layers.includes(layer)
        ? ready({ view: viewOf(box), frame })
        : unserved('layer'),
    winds: async (_view, _height, _signal, hold) => {
      const made = take(source, hold);
      return state === 'ready' ? made : null;
    },
    surfaceWinds: async (_view, { withGround }, _signal, hold) => {
      const winds = take(source, hold);
      const groundAt = (): number | null => (withGround ? (ground ?? null) : null);
      return state === 'ready' ? (Object.assign(winds, { groundAt }) as typeof winds) : null;
    },
    lift: async (_view, _signal, hold) =>
      lift && {
        ...{ mosaic: take(lift, hold), grid: GRID },
        ...{ top: LAYERS['usable-lift-msl'], depth: LAYERS['usable-lift-agl'] }
      },
    layer: async (layer, _view, _signal, hold) => {
      const served = layers[layer];
      if (served instanceof Error) throw served;
      const reduction = publishedReduction(layer, LAYERS[layer]);
      return served ? { mosaic: take(served, hold), grid: air.grid ?? GRID, reduction } : null;
    }
  };
  return { maps: own, requests, held, loadHeight };
}
/** Reads, waits, and reads again. */
export async function answerOf<T>(ask: () => Reading<T>): Promise<Reading<T>> {
  ask();
  await vi.advanceTimersByTimeAsync(200);
  return ask();
}
