/**
 * The whole app on the sample week, in a page without pixels: every screen is built and every command runs, nothing is measured or painted.
 * For tests that start with `@vitest-environment happy-dom`.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { mapReading, type Feed, type Week } from '@av/feed';
import { createSheet } from '@av/map';
import { latLon, xy, type LatLon } from '@av/pilot';
import { createSampleFeed, ROUTES, sampleLand, type SampleFeed, type SampleOptions } from '@av/sample';
import { sampleAssets } from '@av/sample/assets';
import { start } from '../src/app.ts';
import { render } from '../src/core/frames.ts';
import { act, beforeDraw } from '../src/core/run.ts';
import { reset, S, type Message } from '../src/core/state.ts';
import { stopFlight } from '../src/map/camera.ts';
import { warmUp } from '../src/parts/panes.ts';
import { exorcise } from '../src/shell/ghosts.ts';
import { faults } from './faults.ts';
import { furnish } from './pens.ts';

const assets = sampleAssets();
export const NOON = 13;
/** Routes a pilot kept. */
const KEPT = ROUTES.map(({ id, name, pts }) => ({ id, name, points: pts.map(([lat, lon]) => xy(lat, lon)) }));
type Options = Omit<SampleOptions, 'assets'>;
export const sampleFeed = (options: Options = {}): SampleFeed => createSampleFeed({ assets, ...options });
/** The same feed with some of its doors changed. */
export const changed = (feed: Feed, doors: Partial<Feed>): Feed =>
  new Proxy(feed, {
    get: (own, name) => (name in doors ? doors[name as keyof Feed] : Reflect.get(own, name))
  });
type Known = ReturnType<Week['at']>;
/** The same forecast with other hours, at a place and along a line. `t` counts hours as the screen does. */
export function withHours(feed: SampleFeed, change: (hour: Known, t: number) => Known): Feed {
  const again = (week: Week, place: LatLon): Week => ({
    ...week,
    at: ms => change(week.at(ms), feed.clock(place).t(ms))
  });
  return changed(feed, {
    week: (place, ...how) => mapReading(feed.week(place, ...how), week => again(week, place)),
    along: (...how) =>
      mapReading(feed.along(...how), ({ near }) => ({
        near(at) {
          const week = near(at);
          return week && again(week, latLon(at));
        }
      }))
  });
}
/** Waits until a check holds, for as long as a slow machine needs. */
export const eventually = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 8000 });
/** No test of the file may leave a complaint on the console. Spies end with their test, so each gets its own. */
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
  /** What the app has said since the last walk, newest last: a message leaves by itself, sooner than a slow machine reads it. */
  readonly said: readonly Message[];
  /** Lets the screen settle: every draw that is asked for, and what those ask for. */
  settle(): Promise<void>;
  /** Runs commands one after another and lets the screen settle after each. */
  go(...acts: readonly string[]): Promise<void>;
  /** Starts over at noon, runs commands, and answers what is wrong with the screen they lead to. */
  walk(acts: readonly string[]): Promise<string[]>;
}
interface PhoneOptions extends Options {
  readonly w?: number;
  readonly h?: number;
  readonly begin?: () => void;
}
const DRAWS = 3;
/** The only file a screen loads by itself. */
const SKIES = 'apps/web/src/guide/skies/skies.json';
const fetchHere = async (url: string | URL | Request): Promise<Response> =>
  String(url).includes('skies') ? new Response(readFileSync(SKIES)) : new Response(null, { status: 404 });

/** One phone for each test file: the app has one state. */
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
  /* parts that load on their first use are here before the first tap */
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
      exorcise(root);
    },
    async go(...acts) {
      for (const one of acts) {
        act(one);
        await phone.settle();
      }
    },
    async walk(acts) {
      /* the map may still be on its way from the walk before */
      stopFlight();
      reset({ t: NOON, routes: KEPT });
      said.length = 0;
      await phone.settle();
      await phone.go(...acts);
      return faults(root);
    }
  };
  await phone.settle();
  return phone;
}
