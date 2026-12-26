/**
 * The whole app on the sample week, in a page without pixels: every screen is built and every command runs, but nothing is measured or painted.
 * For tests that start with `@vitest-environment happy-dom`.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { mapReading, type Choice, type Feed, type Week } from '@av/feed';
import { createSheet } from '@av/map';
import { latLon, xy, type LatLon } from '@av/pilot';
import { createSampleFeed, ROUTES, sampleLand, type SampleFeed, type SampleOptions } from '@av/sample';
import { sampleAssets } from '@av/sample/assets';
import type { Hour } from '@av/sky';
import { QUIET } from '../../../packages/pilot/test/noon.ts';
import { start } from '../src/app.ts';
import { showTime } from '../src/core/clockwork.ts';
import { render } from '../src/core/frames.ts';
import { readLink } from '../src/core/link/index.ts';
import { act, beforeDraw } from '../src/core/run.ts';
import { reset, S, type Message } from '../src/core/state.ts';
import { stopFlight } from '../src/map/camera.ts';
import { warmUp } from '../src/parts/panes.ts';
import { follow } from '../src/places/follow.ts';
import { removeLeaving } from '../src/shell/leaving.ts';
import { faults } from './faults.ts';
import { furnish } from './pens.ts';

const assets = sampleAssets();
export const NOON = 13;
/** Saved routes. */
const KEPT = ROUTES.map(({ id, name, pts }) => ({ id, name, points: pts.map(([lat, lon]) => xy(lat, lon)) }));
type Options = Omit<SampleOptions, 'assets'>;
export const sampleFeed = (options: Options = {}): SampleFeed => createSampleFeed({ assets, ...options });
/** The feed with some of its methods replaced. */
export const changed = (feed: Feed, doors: Partial<Feed>): Feed =>
  new Proxy(feed, {
    get: (own, name) => (name in doors ? doors[name as keyof Feed] : Reflect.get(own, name))
  });
type Known = ReturnType<Week['at']>;
/** The forecast with other hours, at a place and along a line. `t` counts hours in the clock of the app. */
export function withHours(feed: SampleFeed, change: (hour: Known, t: number, choice: Choice) => Known): Feed {
  const again = (week: Week, place: LatLon, choice: Choice): Week => ({
    ...week,
    at: ms => change(week.at(ms), feed.clock(place).t(ms), choice)
  });
  return changed(feed, {
    week: (place, choice, first) => mapReading(feed.week(place, choice, first), week => again(week, place, choice)),
    along: (points, choice, first) =>
      mapReading(feed.along(points, choice, first), ({ at }) => ({
        at: (place, ms) => change(at(place, ms), feed.clock(latLon(place)).t(ms), choice) ?? null
      }))
  });
}
/** The changes that make an hour dry and clear, with all of its checks made. */
export const DRY = {
  ...{ rain: 0, storm: 0, risks: QUIET, rough: false },
  cover: { all: 0, low: 0, mid: 0, high: 0 }
} satisfies Partial<Hour>;
/** Waits until a check passes. */
export const eventually = <T>(check: () => T): Promise<T> => vi.waitFor(check, { timeout: 8000 });
/** Fails a test that logs an error or a warning. */
export function quietly(): void {
  const complaints: unknown[][] = [];
  beforeEach(() => {
    complaints.length = 0;
    vi.spyOn(console, 'error').mockImplementation((...words) => void complaints.push(words));
  });
  afterEach(() => {
    expect(complaints).toEqual([]);
  });
}

interface Phone {
  readonly root: HTMLElement;
  readonly feed: SampleFeed;
  /** Messages since the last walk, newest last. A message disappears by itself, possibly before a slow machine reads it. */
  readonly said: readonly Message[];
  /** Waits for all requested draws, and for the ones they request. */
  settle(): Promise<void>;
  /** Runs commands in order, or follows links, with all draws after each. */
  go(...acts: readonly string[]): Promise<void>;
  /** Resets the app to noon, runs commands, and returns the errors in the markup of the screen. */
  walk(acts: readonly string[]): Promise<string[]>;
}
interface PhoneOptions extends Options {
  readonly w?: number;
  readonly h?: number;
  readonly begin?: () => void;
}
const DRAWS = 3;
/** The only file a screen requests by itself. */
const SKIES = 'apps/web/src/guide/skies/skies.json';
const fetchHere = async (url: string | URL | Request): Promise<Response> =>
  String(url).includes('skies') ? new Response(readFileSync(SKIES)) : new Response(null, { status: 404 });

/** One for each test file, because the app has one state. */
export async function openPhone({ w = 390, h = 844, begin, ...options }: PhoneOptions = {}): Promise<Phone> {
  furnish(w, h);
  Object.assign(globalThis, { fetch: fetchHere });
  const root = Object.assign(document.createElement('div'), { id: 'app' });
  document.body.replaceChildren(root);
  const feed = sampleFeed(options);
  start({
    root,
    feed,
    ground: async look => {
      const sheet = createSheet(sampleLand(assets));
      sheet.look(look);
      return sheet;
    },
    ...(begin ? { begin } : {})
  });
  /* loads the parts that load on first use */
  await Promise.all([warmUp(), import('../src/shell/wide/Wide.tsx'), import('../src/relief/Relief.tsx')]);

  const said: Message[] = [];
  beforeDraw(() => {
    if (S.message && S.message !== said.at(-1)) said.push(S.message);
  });
  const draw = (): Promise<void> =>
    new Promise(done => {
      render();
      requestAnimationFrame(() => setTimeout(done, 0));
    });
  const phone: Phone = {
    root,
    feed,
    said,
    async settle() {
      for (let i = 0; i < DRAWS; i++) await draw();
      removeLeaving(root);
    },
    async go(...acts) {
      for (const one of acts) {
        if (one.startsWith('?')) follow(readLink(one));
        else act(one);
        await phone.settle();
      }
    },
    async walk(acts) {
      /* the map and the time may still move because of the previous walk */
      stopFlight();
      showTime(null);
      reset({ t: NOON, routes: KEPT, hasLimits: true });
      said.length = 0;
      await phone.settle();
      await phone.go(...acts);
      return faults(root);
    }
  };
  await phone.settle();
  return phone;
}
