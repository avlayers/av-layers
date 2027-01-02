/**
 * The whole app on the sample week, in a page without pixels. All test files of a worker share it. `open` puts it back to noon on the first
 * day, with a plain map and without animations. Time stands still until `settle` lets it pass.
 */
import { readFileSync } from 'node:fs';
import { render as renderInto } from 'preact';
import { vi } from 'vitest';
import type {
  Route3DCallbacks,
  Route3DCameraMode,
  Route3DController,
  Route3DData,
  Route3DViewState
} from '@av/route3d/contract';
import { mapReading, valueOf, type Choice, type Feed, type Week } from '@av/feed';
import { createSheet, Stage } from '@av/map';
import { latLon, xy, type LatLon, type Pos } from '@av/pilot';
import { createSampleFeed, ROUTES, sampleLand } from '@av/sample';
import { sampleAssets } from '@av/sample/assets';
import type { Hour } from '@av/air';
import {
  actText,
  beforeDraw,
  connect,
  dayBars,
  dayOf,
  endScrub,
  feed as currentFeed,
  frame,
  isCalculating,
  isCommand,
  lazyCommands,
  openBar,
  render,
  reset,
  S,
  stopPlay,
  type Bar,
  type Bars,
  type Message
} from '@av/state/testing';
import { readLink } from '@av/state/link';
import { start } from '../src/app.ts';
import { resetAnnouncement } from '../src/glide/announce.ts';
import { handOver } from '../src/map/camera.ts';
import { follow } from '../src/places/follow.ts';
import { warmUp } from '../src/register.ts';
import { furnish } from './pens.ts';

export const NOON = 13;
export const PHONE = { w: 390, h: 844 };
export const DESKTOP = { w: 1280, h: 800 };
export const assets = sampleAssets();
/** Saved routes. */
const KEPT = ROUTES.map(({ id, name, pts }) => ({ id, name, points: pts.map(([lat, lon]) => xy(lat, lon)) }));
/** A map with launches only. It is drawn in every step, so tests add what they need. */
const PLAIN = { layer: 'call', wind: false, rain: false, meeting: false } as const;
/** The only file that a screen requests by itself. */
const SKIES = 'packages/charts/skies.json';

vi.useFakeTimers({
  toFake: [
    'setTimeout',
    'clearTimeout',
    'setInterval',
    'clearInterval',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'performance'
  ]
});
export const route3dStub = {
  callbacks: null as Route3DCallbacks | null,
  data: null as Route3DData | null,
  northDeg: 0,
  middleLat: 47.26,
  middleLon: 11.39,
  mode: 'overview' as Route3DCameraMode,
  playing: false,
  metres: 0,
  resizes: 0,
  paddingUpdates: 0,
  disposed: false,
  failNext: false
};
const noop = (): void => {};
const FAILED_ROUTE3D: Route3DController = {
  works3d: false,
  updateData: noop,
  setState: noop,
  jumpTo: noop,
  focusPilot: noop,
  resetNorth: noop,
  zoomBy: noop,
  stepCamera: noop,
  resize: noop,
  dispose: noop
};
function emitStubCamera(callbacks: Route3DCallbacks): void {
  callbacks.onCameraChange?.({
    mode: route3dStub.mode,
    northDeg: route3dStub.northDeg,
    middleLat: route3dStub.middleLat,
    middleLon: route3dStub.middleLon
  });
}
export function createStubRoute3D(container: HTMLElement, callbacks: Route3DCallbacks = {}): Route3DController {
  if (route3dStub.failNext) {
    route3dStub.failNext = false;
    callbacks.onError?.('3D not supported on this device');
    return FAILED_ROUTE3D;
  }
  const canvas = Object.assign(document.createElement('canvas'), { className: 'route3d-canvas' });
  container.prepend(canvas);
  Object.assign(route3dStub, { callbacks, disposed: false, resizes: 0, paddingUpdates: 0 });
  return {
    works3d: true,
    updateData(next: Route3DData) {
      route3dStub.data = next;
      const tp = next.turnpoints[0];
      if (tp) Object.assign(route3dStub, { middleLat: tp.lat, middleLon: tp.lon });
      queueMicrotask(() => callbacks.onDrawn?.());
    },
    setState(patch: Partial<Route3DViewState>) {
      if (patch.padding) route3dStub.paddingUpdates++;
      if (patch.metres !== undefined) route3dStub.metres = patch.metres;
      if (patch.cameraMode !== undefined) {
        route3dStub.mode = patch.cameraMode;
        emitStubCamera(callbacks);
      }
      if (patch.playing !== undefined && patch.playing !== route3dStub.playing) {
        route3dStub.playing = patch.playing;
        callbacks.onPlayingChange?.(patch.playing);
      }
    },
    jumpTo(target) {
      if (target.metres !== undefined) {
        route3dStub.metres = target.metres;
        callbacks.onMetresChange?.(target.metres, route3dStub.data?.startMs ?? 0);
      }
      if (target.mode) {
        route3dStub.mode = target.mode;
        emitStubCamera(callbacks);
      }
    },
    focusPilot: () => {
      route3dStub.mode = 'chase';
      emitStubCamera(callbacks);
    },
    resetNorth: () => {
      route3dStub.northDeg = 0;
      emitStubCamera(callbacks);
    },
    zoomBy: noop,
    stepCamera(dxPx: number, dyPx: number) {
      route3dStub.mode = 'free';
      route3dStub.northDeg = (((route3dStub.northDeg + dxPx * 0.35) % 360) + 360) % 360;
      route3dStub.middleLat += -dyPx * 0.001;
      emitStubCamera(callbacks);
    },
    resize: () => {
      route3dStub.resizes++;
    },
    dispose: () => {
      route3dStub.disposed = true;
      canvas.remove();
    }
  };
}
furnish(frame);
Object.assign(globalThis, {
  fetch: async (url: string | URL | Request) =>
    String(url).includes('skies') ? new Response(readFileSync(SKIES)) : new Response(null, { status: 404 })
});
/** A map of its own around a latitude, 200 px wide and high. */
export function sheetOf(lat: number): { readonly stage: Stage; readonly c: CanvasRenderingContext2D } {
  const [x, y] = xy(lat, 11);
  const hands = { tap() {}, longPress() {}, pressMark() {}, isStill: () => true };
  const stage = new Stage({ x, y, k: 1 }, hands, () => {});
  stage.size = { w: 200, h: 200, below: 0 };
  return { stage, c: stage.sheet('lines') };
}
/* ---- the feed ---- */
/** The sample week without the data that no server supplies yet, as in production, and with them. */
export const feed = createSampleFeed({ assets, gaps: true });
export const fullFeed = createSampleFeed({ assets });
/** A feed with some of its methods replaced. A day is from the week unless it is replaced too. */
export function changed(doors: Partial<Feed>, of: Feed = feed): Feed {
  const all = { ...(doors.week && { day: doors.week }), ...doors };
  return new Proxy(of, {
    get: (own, name) => (name in all ? all[name as keyof Feed] : Reflect.get(own, name))
  });
}
type Known = ReturnType<Week['at']>;
/** The place and the moment of an hour. `t` counts hours in the clock of the app. */
interface When {
  readonly t: number;
  readonly choice: Choice;
  readonly at: Pos;
}
/** The forecast with other hours: at a place, along a line, in a list, and for the launches on the map. */
export function withHours(change: (hour: Known, when: When) => Known): Feed {
  const whenAt = ({ lat, lon }: LatLon, ms: number, choice: Choice): When => ({
    t: feed.clock({ lat, lon }).t(ms),
    choice,
    at: xy(lat, lon)
  });
  return changed({
    week: (place, choice, first) =>
      mapReading(feed.week(place, choice, first), week => ({
        ...week,
        at: ms => change(week.at(ms), whenAt(place, ms, choice))
      })),
    along: (points, choice, first) =>
      mapReading(feed.along(points, choice, first), week => ({
        at: (at, ms) => change(week.at(at, ms), whenAt(latLon(at), ms, choice))
      })),
    hoursAt: (places, ms, choice) =>
      mapReading(feed.hoursAt(places, ms, choice), hours =>
        hours.map((hour, i) => change(hour, whenAt(places[i]!, ms, choice)))
      ),
    launchHours: (view, ms, choice, step) =>
      mapReading(feed.launchHours(view, ms, choice, step), hours => {
        const launches = valueOf(feed.launches(view)) ?? [];
        return new Map(launches.map(spot => [spot.id, change(hours.get(spot.id), whenAt(spot, ms, choice)) ?? null]));
      })
  });
}
/** Changes the hours that have a forecast, everywhere in the same way. `t` counts hours in the clock of the app. */
export function eachHour(change: (hour: Hour, t: number) => Hour): Feed {
  /* an hour is read thousands of times along a route, and what is known of it is cached by its object */
  const hours = new WeakMap<Hour, Hour>();
  return withHours((hour, { t }) => {
    if (!hour) return hour;
    const other = hours.get(hour) ?? change(hour, t);
    hours.set(hour, other);
    return other;
  });
}

/* ---- the page ---- */
export const root = Object.assign(document.createElement('div'), { id: 'app' });
document.body.replaceChildren(root);
/** Messages since the app was opened, newest last. */
export const said: Message[] = [];
start({
  root,
  feed,
  ground: async look => {
    const sheet = createSheet(sampleLand(assets));
    sheet.look(look);
    return sheet;
  }
});
beforeDraw(() => {
  if (S.message && S.message !== said.at(-1)) said.push(S.message);
});
/* the app is idle, so it warms up */
vi.advanceTimersByTime(1200);
/** Commands that are not defined in the part that is loaded for them. */
export const undefinedCommands: string[] = [];
for (const [name, load] of lazyCommands()) {
  await load();
  if (!isCommand(name)) undefinedCommands.push(name);
}
await warmUp();
/* parts that no command loads eagerly before first use */
await import('../src/shell/wide/Wide.tsx');
await import('@av/route3d');

/** A frame, ms, and the frames after which the draws that a draw requests are done. */
const FRAME = 17;
const FRAMES = 5;
/** Lets promises finish. It is faster than the timers that wait for them. */
const promises = (): Promise<void> => new Promise(done => setImmediate(done));
/** Lets time pass, in steps with a frame in each. */
export async function pass(ms: number, step = FRAME): Promise<void> {
  for (let passed = 0; passed < ms; passed += step) {
    vi.advanceTimersByTime(Math.min(step, ms - passed));
    await promises();
  }
}
/** Lets the app draw what it has requested, and nothing else. */
async function drawn(): Promise<void> {
  do await pass(FRAMES * FRAME);
  while (isCalculating());
}
/** Draws after a change that the app does not know of. */
export async function settle(): Promise<void> {
  render();
  await drawn();
}
/** Runs commands one after the other, or follows a link that starts with `?`. */
export async function go(...acts: readonly string[]): Promise<void> {
  for (const one of acts) {
    if (one.startsWith('?')) {
      follow(readLink(one));
      await settle();
    } else {
      actText(one);
      await drawn();
    }
  }
}
/** Opens the app like a first visit, then runs commands. */
export async function open(...acts: readonly string[]): Promise<void> {
  S.still = true;
  Object.assign(route3dStub, {
    callbacks: null,
    data: null,
    northDeg: 0,
    mode: 'overview' as Route3DCameraMode,
    playing: false,
    metres: 0,
    disposed: false
  });
  handOver();
  stopPlay();
  endScrub();
  reset({ t: NOON, routes: KEPT, still: true });
  /* the back button's entry that an earlier file left unwound: the history of a first visit has none */
  dispatchEvent(new PopStateEvent('popstate'));
  Object.assign(S.map, PLAIN);
  said.length = 0;
  resetAnnouncement();
  await settle();
  await go(...acts);
}
/** The command that opens a route along a line. */
export const setLine = (...points: readonly Pos[]): string => `route-set:${points.map(at => at.join()).join(';')}`;
/** Gives the page another size, for the next draw. */
export const resize = (size: { readonly w: number; readonly h: number }): void => void Object.assign(frame, size);
/** Connects a feed. The app then calculates everything again, so it does nothing if this is the current one. */
export function use(source: Feed): void {
  if (currentFeed() !== source) connect(source);
}
/** Removes everything from the page, which an error in the middle of a draw leaves in pieces. The next draw starts anew. */
export function clear(): void {
  renderInto(null, root);
  root.replaceChildren();
}
/** The pilot has switched the data saver on. */
export const saveData = (): void => void Object.assign(navigator, { connection: { saveData: true } });
/** Puts the feed, the size and the connection back. Runs after every test. */
export function restore(): void {
  use(feed);
  Object.assign(frame, PHONE);
  Reflect.deleteProperty(navigator, 'connection');
}

/* ---- what is on the screen ---- */
/** The first element. Fails without one. */
export function find<T extends Element = HTMLElement>(query: string): T {
  const found = root.querySelector<T>(query);
  if (!found) throw new Error(`Nothing on the screen for ${query}`);
  return found;
}
export const findAll = <T extends Element = HTMLElement>(query: string): readonly T[] => [
  ...root.querySelectorAll<T>(query)
];
export const has = (query: string): boolean => root.querySelector(query) !== null;
export const textOf = (query: string): string | undefined => root.querySelector(query)?.textContent;
export const textsOf = (query: string): readonly string[] => findAll(query).map(({ textContent }) => textContent);
export const nameOf = (query: string): string | null => root.querySelector(query)?.getAttribute('aria-label') ?? null;
export const namesOf = (query: string): readonly (string | null)[] =>
  findAll(query).map(one => one.getAttribute('aria-label'));
/** The verdict in the head of the pane, as its mark and in words. */
export const headMark = (): string | undefined => find('.head .mark').dataset['verdict'];
export const headText = (): string => nameOf('.head [aria-label]')!;
/** The bars of the open day, and the one of the open time. */
export const barsNow = (): Bars => valueOf(dayBars(dayOf(S.t)))!;
export const barNow = (): Bar => openBar(barsNow());
/** The rows of the meteogram on the screen as text, by name. */
export function meteogramRows(): Readonly<Record<string, string>> {
  const label = nameOf('[data-section=meteogram] svg[aria-label^="Meteogram at"]')!;
  const rows = label.slice(label.indexOf(': ') + 2).split('; ');
  return Object.fromEntries(rows.map(row => row.split(': ')).map(([name, value = '']) => [name, value]));
}
/** The run of invented answers over the map. */
export const FROM = { model: 'icon-eu', name: 'ICON-EU', cycle: 0, forced: 0 } as const;
/** Clicks an element and draws. */
export async function tap(query: string): Promise<void> {
  find(query).click();
  await drawn();
}
/** Presses a key on the element with the focus and draws. */
export async function press(key: string, init: KeyboardEventInit = {}): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  (document.activeElement ?? document.body).dispatchEvent(event);
  await drawn();
  return event;
}
