/** Date-line route weather, terrain heights, prohibited airspace, failure honesty, and bounded fetch counts. */
import { describe, expect, it, vi } from 'vitest';
import type { ApiClient, PinnedBuild } from '@av/client';
import type { RegularLatLonGrid } from '@av/contracts/geometry';
import { STATUS_VALID } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import {
  ROUTE_LAYERS,
  ROUTE_NATIVE_LAYERS,
  ROUTE_PACK_SIDE,
  routePackDays,
  type RoutePack
} from '@av/contracts/route-pack';
import {
  airOver,
  boxOf,
  DEFAULT_LIMITS,
  DEFAULT_WING,
  flyRoute,
  GROUND_CELL,
  kmh,
  latLon,
  openCall,
  routeLine,
  type AirZone,
  type Pos
} from '@av/pilot';
import { starReasonCode } from '@av/soaring';
import { buildOf, CYCLE, firstHours, frameOf, NO_STORAGE, NOW } from '../../../test/served.ts';
import { until } from '../../../test/until.ts';
import { clockAt } from '../../clock.ts';
import { blank, lackOf, valueOf } from '../../reading.ts';
import { createDays } from '../days.ts';
import { createGround, TILE } from '../ground.ts';
import { RequestCache } from '../requests.ts';
import { createRuns } from '../runs/index.ts';
import { createWeeks } from '../weeks.ts';
import { createAlong } from './index.ts';
import { createPacks } from './packs.ts';

/** Wrapping global 0.25° grid matching GFS longitude wrap semantics. */
const WRAP_GRID: RegularLatLonGrid = {
  kind: 'regular-latlon',
  lon0: -180,
  lat0: 90,
  dx: 0.25,
  dy: -0.25,
  width: 1440,
  height: 721,
  earthRadiusM: 6_371_229,
  wrapLongitude: true
};
const BUILD = buildOf({ model: 'gfs', id: 'gfs-dl', cycle: CYCLE, hours: firstHours(48), grid: WRAP_GRID });
Object.assign(BUILD.manifest.descriptors.layers, { 'star-rating': { methodId: 'native-star-rating-v19' } });
const CLOCK = clockAt('UTC', NOW);
const NOON = CLOCK.ms(13);
const BEST = { model: null };
const LAT = 65.9;
const isCategory = (layer: string): boolean => (ROUTE_NATIVE_LAYERS as readonly string[]).includes(layer);
const SCALES = ROUTE_LAYERS.map(layer => (isCategory(layer) ? 1 : 10));
const REASON = starReasonCode({ status: 'valid', stars: 3, factor: 'climb', flags: 0, checks: 0 })!;

const NEAR_VALUES: Readonly<Record<string, number>> = {
  'usable-lift-msl': 2400,
  'usable-lift-agl': 2000,
  'thermal-velocity': 1.5,
  'thermal-top-msl': 2500,
  'surface-lcl-msl': 3600,
  'star-rating': 3,
  'star-rating-reason': REASON
};
const FAR_VALUES: Readonly<Record<string, number>> = {
  ...NEAR_VALUES,
  'usable-lift-msl': 3400,
  'usable-lift-agl': 2150,
  'thermal-velocity': 2.4,
  'thermal-top-msl': 3500
};

function wrapPack(build: PinnedBuild, block: readonly [number, number], day: number): RoutePack {
  const all = renderedFrames(build.manifest);
  const [first, count] = routePackDays(all, WRAP_GRID)[day]!;
  const frames = all.slice(first, first + count).map(({ id }) => id);
  const side = ROUTE_PACK_SIDE;
  const values = new Int16Array(ROUTE_LAYERS.length * frames.length * side * side);
  for (const [l, layer] of ROUTE_LAYERS.entries()) {
    for (const [f] of frames.entries()) {
      for (let i = 0; i < side * side; i++) {
        const col = block[0] * side + (i % side);
        const lon = WRAP_GRID.lon0 + col * WRAP_GRID.dx;
        const val = (lon < -179.5 ? FAR_VALUES : NEAR_VALUES)[layer] ?? 0;
        values[(l * frames.length + f) * side * side + i] = Math.round(val * SCALES[l]!);
      }
    }
  }
  return {
    version: 2,
    buildId: build.manifest.buildId,
    block,
    columns: side,
    rows: side,
    frames,
    layers: ROUTE_LAYERS,
    scales: SCALES,
    values,
    flags: new Uint8Array(values.length).fill(STATUS_VALID)
  };
}

function serveAlong(options: { readonly failFar?: () => boolean } = {}) {
  const profiles: { lat: number; lon: number }[] = [];
  const packs: (readonly [number, number])[] = [];
  const api = {
    catalog: async () => [
      { model: 'gfs', available: true, bounds: [-180, -90, 180, 90], cycle: '', nominalDxMeters: 7000 }
    ],
    latest: async () => BUILD,
    isWithdrawn: () => false,
    profile: vi.fn(
      async (
        _build: PinnedBuild,
        asked: { readonly lat: number; readonly lon: number; readonly frames: readonly string[] }
      ) => {
        profiles.push({ lat: asked.lat, lon: asked.lon });
        if (options.failFar?.() && asked.lon < -179.5) throw new Error('503');
        const lift = asked.lon < -179.5 ? 3400 : 2400;
        return {
          frames: asked.frames.map(id => {
            const base = frameOf(id);
            return {
              ...base,
              layers: {
                ...base.layers,
                'usable-lift-msl': { ...base.layers['usable-lift-msl']!, value: lift },
                'thermal-top-msl': { ...base.layers['thermal-top-msl']!, value: lift + 100 },
                'surface-lcl-msl': { ...base.layers['surface-lcl-msl']!, value: 3800 }
              }
            };
          })
        };
      }
    ),
    routePack: vi.fn(async (build: PinnedBuild, block: readonly [number, number], day: number) => {
      packs.push(block);
      if (options.failFar?.() && block[0] === 0) throw new Error('503');
      return wrapPack(build, block, day);
    })
  } as unknown as ApiClient;
  const requests = new RequestCache();
  const runs = createRuns(api, requests, () => NOW, NO_STORAGE);
  const clockOf = () => CLOCK;
  const weeks = createWeeks({ requests, runs, dayOf: createDays(api, requests, runs.leaveOut), clockOf });
  const along = createAlong({ weeks, runs, packs: createPacks(api, requests), clockOf });
  return { along: (line: readonly Pos[]) => along(line, BEST, NOON), profiles, packs, requests };
}

function serveGround(failTile0?: () => boolean) {
  const asked: string[] = [];
  const requests = new RequestCache();
  const ground = createGround(
    requests,
    (z, x, y) => `${z}/${x}/${y}`,
    async blob => {
      const [, x] = (await blob.text()).split('/').map(Number);
      /* Distinct terrain heights: far side (tile x = 0) is 1250 m, near side is 400 m */
      return new Int16Array(TILE * TILE).fill(x === 0 ? 1250 : 400);
    },
    (async (url: string | URL | Request) => {
      const text = String(url);
      asked.push(text);
      const [, x] = text.split('/').map(Number);
      if (failTile0?.() && x === 0) return new Response('down', { status: 503 });
      return new Response(text);
    }) as typeof fetch
  );
  return { ground, asked, requests };
}

describe('along-route weather and terrain across the date line', () => {
  const crossing = routeLine([
    { lat: LAT, lon: 179.9 },
    { lat: LAT, lon: -179.9 }
  ]);
  const control = routeLine([
    { lat: LAT, lon: 11.15 },
    { lat: LAT, lon: 11.35 }
  ]);

  it('reads distinct far-side weather/terrain heights, detects far-side prohibited airspace, and matches control fetch counts', async () => {
    const crossAlong = serveAlong();
    const crossReading = await until(() => {
      const reading = crossAlong.along(crossing);
      expect(reading.state).toBe('ready');
      expect(lackOf(reading)?.state).not.toBe('loading');
      return reading;
    });
    expect(lackOf(crossReading)).toBeNull();
    /* Every profile request used canonical [-180, 180) longitude */
    expect(crossAlong.profiles.length).toBeGreaterThan(0);
    for (const { lon } of crossAlong.profiles) expect(lon >= -180 && lon < 180).toBe(true);

    const weather = valueOf(crossReading)!;
    expect(weather.at(crossing[0]!, NOON)?.lift?.top).toBe(2500);
    expect(weather.at(crossing[1]!, NOON)?.lift?.top).toBe(3500);

    /* Distinct terrain height on the far side of ±180° */
    const crossGround = serveGround();
    const relief = await until(() => {
      const r = crossGround.ground(boxOf(crossing, 60), GROUND_CELL);
      expect(lackOf(r)).toBeNull();
      return valueOf(r)!;
    });
    expect(relief.at(...crossing[0]!)).toBe(400);
    expect(relief.at(...crossing[1]!)).toBe(1250);

    /* Fly the crossing route into a prohibited zone aligned to the far-side world copy */
    const [fx, fy] = crossing[1]!;
    const farNogo: AirZone = {
      name: 'P FarSide',
      kind: 'nogo',
      floor: { metres: 0, overGround: true },
      ceiling: { metres: 4000, overGround: false },
      rings: [
        [
          [fx - 40, fy - 40],
          [fx + 40, fy - 40],
          [fx + 40, fy + 40],
          [fx - 40, fy + 40]
        ]
      ]
    };
    const flown = flyRoute(
      crossing,
      13,
      {
        speed: kmh(20),
        overGround: true,
        wing: DEFAULT_WING,
        limits: DEFAULT_LIMITS,
        zones: [farNogo],
        hasAllZones: true,
        launch: openCall('start-unchecked')
      },
      {
        groundAt: at => relief.at(...at),
        airAt: (at, t) => {
          const hour = weather.at(at, CLOCK.ms(t));
          return hour ? airOver(hour, latLon(at), CLOCK.ms(t)) : null;
        }
      }
    );
    expect(flown.ends).toEqual([400, 1250]);
    expect(flown.metres).toBeGreaterThan(8_900);
    expect(flown.metres).toBeLessThan(9_300);
    expect(flown.verdict).toBe('no');
    expect(flown.stretches.some(({ zone }) => zone?.name === 'P FarSide')).toBe(true);

    /* Tile and profile counts are bounded like an equal-length control at the same latitude */
    const ctrlAlong = serveAlong();
    await until(() => {
      const reading = ctrlAlong.along(control);
      expect(reading.state).toBe('ready');
      expect(lackOf(reading)?.state).not.toBe('loading');
      return reading;
    });
    const ctrlGround = serveGround();
    await until(() => expect(lackOf(ctrlGround.ground(boxOf(control, 60), GROUND_CELL))).toBeNull());
    expect(crossAlong.profiles.length).toBeLessThanOrEqual(ctrlAlong.profiles.length);
    expect(crossAlong.packs.length).toBeLessThanOrEqual(ctrlAlong.packs.length + 1);
    expect(crossGround.asked.length).toBe(ctrlGround.asked.length);
  });

  it('keeps missing far-side terrain and weather explicitly incomplete and unknown on failed coverage', async () => {
    const failedAlong = serveAlong({ failFar: () => true });
    const alongReading = await until(() => {
      const reading = failedAlong.along(crossing);
      expect(reading.state).toBe('ready');
      expect(lackOf(reading)?.state).not.toBe('loading');
      return reading;
    });
    expect(lackOf(alongReading)).toEqual(blank('failed'));
    expect(valueOf(alongReading)!.at(crossing[0]!, NOON)?.lift?.top).toBe(2500);
    expect(valueOf(alongReading)!.at(crossing[1]!, NOON)).toBeNull();

    const failedGround = serveGround(() => true);
    const groundReading = await until(() => {
      const r = failedGround.ground(boxOf(crossing, 60), GROUND_CELL);
      expect(r).toMatchObject({ state: 'ready', rest: blank('failed') });
      return r;
    });
    expect(valueOf(groundReading)!.at(...crossing[0]!)).toBe(400);
    expect(valueOf(groundReading)!.at(...crossing[1]!)).toBeNull();
  });
});
