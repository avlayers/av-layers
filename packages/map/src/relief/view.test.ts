// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Relief } from '@av/pilot';
import { emptyWebgl } from '../../test/webgl.ts';
import type { ReliefScene } from './scene.ts';
import { ReliefView } from './view.ts';

const LEVEL: Relief = { at: () => 1200 };
const BLANK_IMAGE = document.createElement('canvas');

function makeScene(overrides: Partial<ReliefScene> = {}): ReliefScene {
  return {
    t: 12,
    photo: false,
    look: ['light', false],
    light: ['calm'],
    tint: { key: ['none'], paint: () => BLANK_IMAGE, multiplies: false },
    conditions: {
      sun: { from: 180, height: 45 },
      overcast: 0,
      isDark: false,
      isRaining: false,
      inversion: null,
      layers: [],
      storm: null,
      lines: [0, 0, 0],
      heights: () => [null, null, null]
    },
    puffs: [],
    launchView: null,
    chase: null,
    paint: () => BLANK_IMAGE,
    build: () => ({ flat: [], free: [] }),
    moving: () => [],
    ...overrides
  };
}

function stubWebgl(hasWebgl: boolean, own: Record<string, unknown> = {}): void {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
    kind: string
  ) {
    return kind === 'webgl' && hasWebgl ? (emptyWebgl(this, own) as never) : null;
  });
}

function openView({
  hasWebgl = true,
  webgl = {},
  relief = (): Relief | 'coming' | 'lost' => LEVEL,
  size = () => ({ w: 400, h: 400 }),
  scene = makeScene()
}: {
  readonly hasWebgl?: boolean;
  readonly webgl?: Record<string, unknown>;
  readonly relief?: () => Relief | 'coming' | 'lost';
  readonly size?: () => { readonly w: number; readonly h: number };
  readonly scene?: ReliefScene;
} = {}) {
  stubWebgl(hasWebgl, webgl);
  const events: string[] = [];
  const host = {
    subject: () => ({ id: 'launch:elfer', at: [195_900, 129_500] as const, far: 4, along: 0, pitch: 25 }),
    scene: vi.fn(() => {
      events.push('scene');
      return scene;
    }),
    relief: vi.fn(() => {
      events.push('relief');
      return relief();
    }),
    failed: vi.fn(() => {
      events.push('failed');
    }),
    flat: () => ({ x: 195_900, y: 129_500, k: 2 }),
    size: vi.fn(size),
    clouds: () => Promise.resolve(null),
    tap: vi.fn(),
    moved: vi.fn(),
    stopsFlight: () => false,
    isStill: () => true,
    shows: vi.fn(),
    afterDraw: vi.fn(() => {
      events.push('afterDraw');
    })
  };
  const view = new ReliefView(host);
  const el = document.createElement('div');
  document.body.replaceChildren(el);
  view.show(el);
  return { view, host, el, events };
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout']
  });
});

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

it('calls afterDraw after prepareWorld reads terrain when ground is still loading', () => {
  const { host, el, events } = openView({ relief: () => 'coming' });
  vi.advanceTimersByTime(20);
  expect(host.afterDraw).toHaveBeenCalledTimes(1);
  expect(host.scene).not.toHaveBeenCalled();
  expect(el.hasAttribute('data-waits')).toBe(true);
  /* relief must be read before afterDraw so RequestCache keeps the pending ground requests */
  expect(events.at(-1)).toBe('afterDraw');
  expect(events.slice(0, -1)).toContain('relief');
});

it('calls failed and afterDraw when ground loading fails', () => {
  const { host, events } = openView({ relief: () => 'lost' });
  vi.advanceTimersByTime(20);
  expect(host.failed).toHaveBeenCalledTimes(1);
  expect(host.afterDraw).toHaveBeenCalledTimes(1);
  expect(events.indexOf('failed')).toBeLessThan(events.indexOf('afterDraw'));
});

it('calls afterDraw on early return when container is smaller than MIN_PX', () => {
  const { host } = openView({ size: () => ({ w: 20, h: 20 }) });
  vi.advanceTimersByTime(20);
  expect(host.relief).not.toHaveBeenCalled();
  expect(host.afterDraw).toHaveBeenCalledTimes(1);
});

it('calls afterDraw on early return when WebGL is missing or context is lost, and resumes on restore', () => {
  const { host: missingHost } = openView({ hasWebgl: false });
  vi.advanceTimersByTime(20);
  expect(missingHost.afterDraw).toHaveBeenCalledTimes(1);

  const { view, host } = openView({ hasWebgl: true });
  vi.advanceTimersByTime(20);
  expect(host.afterDraw).toHaveBeenCalledTimes(1);
  host.afterDraw.mockClear();
  host.scene.mockClear();

  view.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  expect(view.works3d).toBe(false);
  view.redraw();
  vi.advanceTimersByTime(20);
  expect(host.scene).not.toHaveBeenCalled();
  expect(host.afterDraw).toHaveBeenCalledTimes(1);

  host.afterDraw.mockClear();
  view.canvas.dispatchEvent(new Event('webglcontextrestored'));
  vi.advanceTimersByTime(20);
  expect(view.works3d).toBe(true);
  expect(host.scene).toHaveBeenCalledTimes(1);
  expect(host.afterDraw).toHaveBeenCalledTimes(1);
});

it('skips afterDraw on cached-scene animation frames so in-flight 3D scene requests are not aborted before redraw()', () => {
  let tick = 0;
  let drawnAt = 0;
  let completeAt = 0;
  let sceneReadAt = 0;
  let aborted = false;
  const moving = vi.fn(() => [0, 0, 0, 0, 0, 0, 0]);
  const scene = makeScene({ moving });
  const { view, host } = openView({ scene });
  host.isStill = () => false;
  host.scene.mockImplementation(() => {
    sceneReadAt = ++tick;
    return scene;
  });
  host.afterDraw.mockImplementation(() => {
    completeAt = drawnAt;
    if (sceneReadAt < completeAt) aborted = true;
  });

  /* Initial fresh draw reads the scene and notifies afterDraw once */
  drawnAt = ++tick;
  vi.advanceTimersByTime(20);
  expect([host.scene.mock.calls.length, host.afterDraw.mock.calls.length, aborted]).toEqual([1, 1, false]);

  /* A new app draw calls beginDraw(), advancing drawnAt before Preact's async useEffect(redraw) runs.
     A queued wind-streak tick runs on the cached scene and MUST NOT fire afterDraw(). */
  drawnAt = ++tick;
  vi.advanceTimersByTime(20);
  expect(moving.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect([host.scene.mock.calls.length, host.afterDraw.mock.calls.length, aborted, completeAt < drawnAt]).toEqual([
    1,
    1,
    false,
    true
  ]);

  /* Once redraw() clears the cached scene, the next frame refreshes scene reads and notifies afterDraw() */
  view.redraw();
  vi.advanceTimersByTime(20);
  expect([host.scene.mock.calls.length, host.afterDraw.mock.calls.length, aborted, completeAt]).toEqual([
    2,
    2,
    false,
    drawnAt
  ]);
});

it('cancels a pending animation frame on hide() and draws cleanly when shown again', () => {
  const cancelFrame = vi.spyOn(globalThis, 'cancelAnimationFrame');
  const { view, host, el } = openView();
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  view.hide();
  expect([cancelFrame.mock.calls.length, vi.getTimerCount()]).toEqual([1, 0]);
  vi.advanceTimersByTime(40);
  expect(host.afterDraw).not.toHaveBeenCalled();

  /* Showing again schedules a fresh draw and completes cleanly */
  view.show(el);
  vi.advanceTimersByTime(20);
  expect([host.scene.mock.calls.length, host.afterDraw.mock.calls.length]).toEqual([1, 1]);
});

it('uploads static flat and free shapes once across 60 idle frames, re-uploads on camera move or context restore, and frees when empty', () => {
  const uploads: number[] = [];
  let flatDraws = 0;
  const WALL_FLOATS = 700;
  const FREE_FLOATS = 140;
  const STREAK_FLOATS = 42;
  const walls = Array.from({ length: WALL_FLOATS }, (_, i) => i);
  const free = Array.from({ length: FREE_FLOATS }, (_, i) => i);
  const streaks = Array.from({ length: STREAK_FLOATS }, (_, i) => i);
  let hasWalls = true;
  const build = vi.fn(() => (hasWalls ? { flat: walls, free } : { flat: [], free: [] }));
  const moving = vi.fn(() => streaks);
  const webgl = {
    bufferData(_target: number, data: ArrayBufferView | null) {
      uploads.push(data ? data.byteLength : 0);
    },
    drawArrays(_mode: number, _first: number, count: number) {
      if (count === WALL_FLOATS / 7) flatDraws++;
    }
  };
  const { view, host } = openView({ webgl, scene: makeScene({ build, moving }) });
  host.isStill = () => false;

  /* 60 frames at ~60 fps with camera at rest and wind streaks animating */
  for (let i = 0; i < 60; i++) vi.advanceTimersByTime(17);

  const wallBytes = WALL_FLOATS * 4;
  const freeBytes = FREE_FLOATS * 4;
  const streakBytes = STREAK_FLOATS * 4;
  expect(build).toHaveBeenCalledTimes(1);
  expect(uploads.filter(b => b === wallBytes)).toHaveLength(1);
  expect(uploads.filter(b => b === freeBytes)).toHaveLength(1);
  expect(uploads.filter(b => b === streakBytes).length).toBeGreaterThanOrEqual(60);
  expect(flatDraws).toBeGreaterThanOrEqual(60);

  /* Turning the camera rebuilds and uploads updated camera-facing edges once */
  uploads.length = 0;
  view.turn(20, 0);
  vi.advanceTimersByTime(17);
  expect(uploads.filter(b => b === wallBytes)).toHaveLength(1);

  /* Lost and restored WebGL context re-uploads static shapes into the new painter buffers */
  uploads.length = 0;
  view.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  view.canvas.dispatchEvent(new Event('webglcontextrestored'));
  vi.advanceTimersByTime(17);
  expect(uploads.filter(b => b === wallBytes)).toHaveLength(1);
  expect(uploads.filter(b => b === freeBytes)).toHaveLength(1);

  /* Turning airspace off frees the static buffers with 0-byte uploads once */
  uploads.length = 0;
  hasWalls = false;
  view.redraw();
  vi.advanceTimersByTime(17);
  expect(uploads.filter(b => b === 0)).toHaveLength(2);
  uploads.length = 0;
  view.redraw();
  vi.advanceTimersByTime(17);
  expect(uploads.filter(b => b === 0)).toHaveLength(0);
});

it('caps the cached-scene streak loop at 12 ms while keeping dt in elapsed time', () => {
  const dts: number[] = [];
  const moving = vi.fn((_ctx, dt: number) => {
    dts.push(dt);
    return Array.from({ length: 42 }, () => 0);
  });
  let now = 0;
  const queued: FrameRequestCallback[] = [];
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(cb => {
    queued.push(cb);
    return queued.length;
  });
  const flush = (ms: number): void => {
    now += ms;
    const pending = queued.splice(0);
    for (const cb of pending) cb(now);
  };

  const { host } = openView({ scene: makeScene({ moving }) });
  host.isStill = () => false;

  /* Initial draw runs immediately */
  flush(8);
  expect(dts).toHaveLength(1);

  /* 120 Hz tick (8 ms <= 12 ms) skips drawing on the cached scene */
  flush(8);
  expect(dts).toHaveLength(1);

  /* Next 120 Hz tick (16 ms > 12 ms) draws with the full 16 ms elapsed dt */
  flush(8);
  expect(dts).toHaveLength(2);
  expect(dts[1]).toBeCloseTo(0.016, 4);
});
