/** A fake `@av/packs` session over packs as v1 stores them, and a fake app host, for the offline areas engine. */
import { vi } from 'vitest';
import { SITE_TILES } from '@av/client/site-version';
import type { Packs, PacksState, SavedPlaces } from '@av/packs/session';
import type { Pack, PackBuild } from '@av/packs/store';
import type { OfflineHost } from '../src/live/areas/index.ts';

export const NOW = Date.UTC(2027, 0, 1, 12);
const HOUR = 3_600_000;
const build = (model: string, more: Partial<PackBuild> = {}): PackBuild => ({
  model,
  buildId: `${model}-1`,
  cycle: '2027-01-01T06:00:00Z',
  throughMs: NOW + 48 * HOUR,
  held: true,
  verified: true,
  heldAt: NOW - HOUR,
  ...more
});
/** Packs as v1 stores them: an area, the kept route, a starred launch, and one whose refresh stopped. */
export const V1: readonly Pack[] = [
  {
    id: 'a1',
    name: 'Stubai',
    bounds: [11, 47, 11.3, 47.2],
    detail: [],
    createdAt: NOW - 24 * HOUR,
    whole: true,
    map: true,
    siteVersion: SITE_TILES.version,
    points: [{ lat: 47.1, lon: 11.1 }],
    builds: [build('icon-d2')]
  },
  {
    id: 'route',
    name: 'Route',
    bounds: [11, 47, 11.5, 47.5],
    detail: [],
    line: [
      { lat: 47.1, lon: 11.1 },
      { lat: 47.4, lon: 11.4 }
    ],
    createdAt: NOW - 24 * HOUR,
    siteVersion: SITE_TILES.version,
    builds: [build('icon-d2', { routeDays: { held: 2, total: 3 } })]
  },
  {
    id: 'site:elfer',
    name: 'Elfer',
    bounds: [11.3, 47.1, 11.4, 47.2],
    detail: [],
    createdAt: NOW - 24 * HOUR,
    siteVersion: SITE_TILES.version,
    builds: [build('icon-d2')]
  },
  {
    id: 'a2',
    name: 'Zillertal',
    bounds: [11.8, 47.1, 12, 47.3],
    detail: [],
    createdAt: NOW - 48 * HOUR,
    map: false,
    whole: false,
    builds: [build('gfs', { buildId: 'gfs-1' })]
  }
];
export const idle: PacksState = {
  packs: V1,
  active: null,
  pass: null,
  busy: false,
  failed: null,
  usage: 1e8,
  quota: 2e9,
  persisted: true
};

export function session(state = idle) {
  const listeners: ((next: PacksState) => void)[] = [];
  const calls = {
    add: vi.fn(async (..._: unknown[]) => {}),
    remove: vi.fn(async (..._: unknown[]) => {}),
    sync: vi.fn(async (..._: unknown[]) => {}),
    retitle: vi.fn(async (..._: unknown[]) => {}),
    cancel: vi.fn()
  };
  const packs = {
    state: () => state,
    subscribe: (listen: (next: PacksState) => void) => void listeners.push(listen),
    progress: () => (state.active ? state.active.done / state.active.total : null),
    estimate: vi.fn(async () => ({ map: 3e7, weather: 2e7, headroom: 1e7, points: [], builds: [] })),
    dispose: vi.fn(),
    ...calls
  } as unknown as Packs;
  const change = (next: PacksState): void => {
    state = next;
    for (const listen of listeners) listen(next);
  };
  return { packs, calls, change };
}
export function hostOf(serving = true) {
  const settings = new Map<string, string>();
  let watch = (): void => {};
  const link = { offline: false, constrained: false, wifi: true };
  let places: SavedPlaces = { launches: [], recent: [], route: null };
  let on = { link: () => {}, front: () => {}, saved: () => {} };
  const host: OfflineHost = {
    worker: async () => {},
    serving: () => serving,
    watchServing: listen => {
      watch = listen ?? (() => {});
    },
    settings: {
      read: key => settings.get(key) ?? null,
      write: (key, value) => void (value === null ? settings.delete(key) : settings.set(key, value))
    },
    knowsWifi: true,
    holdReloads: vi.fn(),
    stopWith: () => {},
    saved: () => places,
    link: () => link,
    watch: given => {
      on = given;
      return () => {
        on = { link: () => {}, front: () => {}, saved: () => {} };
      };
    },
    tell: vi.fn()
  };
  const serve = (): void => {
    serving = true;
    watch();
  };
  /** Stars, opened launches and the kept route change, told through the watch or, with `isTold` false, by the caller. */
  const star = (next: Partial<SavedPlaces>, isTold = true): void => {
    places = { ...places, ...next };
    if (isTold) on.saved();
  };
  return { host, settings, serve, link, star, on: () => on };
}
