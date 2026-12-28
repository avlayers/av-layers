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

function stubWebgl(hasWebgl: boolean): void {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
    kind: string
  ) {
    return kind === 'webgl' && hasWebgl ? (emptyWebgl(this) as never) : null;
  });
}

function openView({
  hasWebgl = true,
  relief = (): Relief | 'coming' | 'lost' => LEVEL,
  size = () => ({ w: 400, h: 400 }),
  scene = makeScene()
}: {
  readonly hasWebgl?: boolean;
  readonly relief?: () => Relief | 'coming' | 'lost';
  readonly size?: () => { readonly w: number; readonly h: number };
  readonly scene?: ReliefScene;
} = {}) {
  stubWebgl(hasWebgl);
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

it('calls afterDraw after full paint and even when cached shapes skip scene.build()', () => {
  const build = vi.fn(() => ({ flat: [], free: [] }));
  const moving = vi.fn(() => [0, 0, 0, 0, 0, 0, 0]);
  const scene = makeScene({ build, moving });
  const { host } = openView({ scene });
  /* allow animation frames so moving triggers a second draw with unchanged camera */
  host.isStill = () => false;
  vi.advanceTimersByTime(20);
  expect([build.mock.calls.length, host.afterDraw.mock.calls.length]).toEqual([1, 1]);
  /* second frame hits built camera cache and skips build(), yet still invokes afterDraw() */
  vi.advanceTimersByTime(20);
  expect(host.afterDraw.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(build).toHaveBeenCalledTimes(1);
});

it('cancels a pending animation frame on hide()', () => {
  const { view, host } = openView();
  view.hide();
  vi.advanceTimersByTime(40);
  expect(host.afterDraw).not.toHaveBeenCalled();
});
