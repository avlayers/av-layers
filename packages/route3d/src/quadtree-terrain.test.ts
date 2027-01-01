import * as THREE from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QuadtreeTerrain } from './quadtree-terrain.ts';

// Any height tile that answers reads 1000 m plus its row, so a wrong tile or place in it shows.
vi.mock('@av/client/terrain', async own => ({
  ...(await own<typeof import('@av/client/terrain')>()),
  decodeTerrarium: async () => Int16Array.from({ length: 512 * 512 }, (_, i) => 1000 + Math.floor(i / 512))
}));

/** The part of a node that says what it shows. */
interface Node {
  readonly state: string;
  readonly mesh: THREE.Mesh | null;
  readonly children: readonly Node[] | null;
}
const isAnyShown = (node: Node): boolean => !!node.mesh?.visible || (node.children?.some(isAnyShown) ?? false);
/** Once over the whole node: its own mesh, or all of its children's. */
function isShownOnce(node: Node): boolean {
  if (node.mesh?.visible) return !node.children?.some(isAnyShown);
  return node.children?.every(isShownOnce) ?? false;
}

beforeEach(() => {
  const pen = { createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: () => {} };
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => pen }) });
});
afterEach(() => vi.unstubAllGlobals());

it('covers the view with each piece of ground once, whatever the camera does while tiles load', async () => {
  const terrain = new QuadtreeTerrain({
    originLat: 47,
    originLon: 11,
    routeSpanM: 32_000,
    exaggeration: 1,
    maxAnisotropy: 1,
    online: false,
    useTopo: true,
    heightTiles: '',
    imagery: null,
    splitPx: 700,
    fallbackElevation: () => () => 1000
  });
  const roots = (terrain as unknown as { readonly roots: readonly Node[] }).roots;
  const camera = new THREE.PerspectiveCamera(75, 1, 10, 300_000);
  let seed = 3;
  const random = (): number => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const target = new THREE.Vector3();
  let checked = 0;
  for (let step = 0; step < 80; step++) {
    target.set((random() - 0.5) * 60_000, 1000, (random() - 0.5) * 60_000);
    camera.position.set(target.x + (random() - 0.5) * 30_000, 1200 + random() ** 3 * 60_000, target.z + (random() - 0.5) * 30_000);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    // The first cover leaves out the ground beside the view.
    const wasCovered = terrain.isCovered;
    terrain.update(camera, 600);
    if (wasCovered) {
      const wrong = roots.filter(root => root.state === 'ready' && !isShownOnce(root));
      expect(wrong, `step ${step}`).toEqual([]);
      checked += roots.filter(isShownOnce).length;
    }
    if (random() < 0.6) await new Promise(resolve => setTimeout(resolve));
  }
  expect(checked).toBeGreaterThan(300);
  terrain.dispose();
}, 30_000);

it('asks a missing tile once, a failed one after longer waits, and all of them when the network returns', async () => {
  vi.useFakeTimers();
  const nav = { onLine: true };
  vi.stubGlobal('navigator', nav);
  let status = 404;
  let headers = {};
  const fetched = vi.fn(async () => new Response(null, { status, headers }));
  vi.stubGlobal('fetch', fetched);
  const open = (heightTiles: string) => {
    const onChange = vi.fn();
    const terrain = new QuadtreeTerrain({
      originLat: 47, originLon: 11, routeSpanM: 32_000, exaggeration: 1, maxAnisotropy: 1, online: false, useTopo: true, heightTiles, splitPx: 1e9,
      fallbackElevation: () => () => 1000, onChange
    });
    const camera = new THREE.PerspectiveCamera(75, 1, 10, 300_000);
    camera.position.set(0, 3000, 0);
    camera.lookAt(5000, 1000, 5000);
    camera.updateMatrixWorld();
    for (let i = 0; i < 3; i++) terrain.update(camera, 600);
    return { terrain, onChange };
  };
  const callsIn = async (ms: number) => {
    fetched.mockClear();
    await vi.advanceTimersByTimeAsync(ms);
    return fetched.mock.calls.length;
  };

  const missing = open('https://missing.test/{z}/{x}/{y}');
  await callsIn(1000);
  missing.onChange.mockClear();
  expect([await callsIn(600_000), missing.onChange.mock.calls.length]).toEqual([0, 0]);
  missing.terrain.dispose();

  // The service worker's 404 speaks for this device, so the server is asked again.
  headers = { 'x-av-miss': '1' };
  const unheld = open('https://unheld.test/{z}/{x}/{y}');
  await callsIn(1000);
  expect(await callsIn(30_000)).toBeGreaterThan(0);
  unheld.terrain.dispose();
  headers = {};

  status = 503;
  const failing = open('https://failing.test/{z}/{x}/{y}');
  await callsIn(1000);
  const first = await callsIn(30_000);
  expect(first).toBeGreaterThan(0);
  expect(await callsIn(30_000)).toBeLessThanOrEqual(first);
  nav.onLine = false;
  await callsIn(600_000);
  expect(await callsIn(600_000)).toBe(0);
  nav.onLine = true;
  fetched.mockClear();
  window.dispatchEvent(new Event('online'));
  expect(fetched).toHaveBeenCalled();
  failing.terrain.dispose();
  vi.useRealTimers();
});

it('stops waiting for a height tile that never arrives', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('fetch', () => new Promise(() => {}));
  const terrain = new QuadtreeTerrain({
    originLat: 47, originLon: 11, routeSpanM: 32_000, exaggeration: 1, maxAnisotropy: 1, online: false, useTopo: true, heightTiles: 'https://stalled.test/{z}/{x}/{y}', splitPx: 360, fallbackElevation: () => null
  });
  const camera = new THREE.PerspectiveCamera(75, 1, 10, 300_000);
  camera.position.set(0, 3000, 0);
  camera.updateMatrixWorld();
  const isCoveredAfter = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    terrain.update(camera, 600);
    return terrain.isCovered;
  };
  expect([await isCoveredAfter(0), await isCoveredAfter(1000), await isCoveredAfter(10_000)]).toEqual([false, false, true]);
  expect(terrain.sampleElevationM(47, 11)).toBe(500);
  expect(terrain.knownElevationM(47, 11)).toBeNull();
  terrain.dispose();
  vi.useRealTimers();
});

it('gives up a stalled picture, asks again, and frees each picture once with the last tile that shows it', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('navigator', { onLine: true });
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const late = new AbortController();
    setTimeout(() => late.abort(), ms);
    return late.signal;
  });
  let isStalled = true;
  const pictures: { readonly url: string; readonly close: () => void }[] = [];
  const asked = vi.fn((url: string, { signal }: { readonly signal: AbortSignal }) => {
    if (url.includes('heights')) return Promise.resolve(new Response(null, { status: 404 }));
    if (!isStalled) return Promise.resolve(new Response(url));
    return new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(new Error('late'))));
  });
  vi.stubGlobal('fetch', asked);
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    const picture = { url: await blob.text(), close: vi.fn() };
    pictures.push(picture);
    return picture;
  });
  const terrain = new QuadtreeTerrain({
    originLat: 47,
    originLon: 11,
    routeSpanM: 32_000,
    exaggeration: 1,
    maxAnisotropy: 1,
    online: true,
    useTopo: false,
    heightTiles: 'https://heights.test/{z}/{x}/{y}',
    imagery: { url: 'https://pictures.test/{z}/{x}/{y}', size: 512, deepest: 17 },
    splitPx: 700,
    fallbackElevation: () => () => 1000
  });
  const camera = new THREE.PerspectiveCamera(75, 1, 10, 300_000);
  camera.position.set(0, 3000, 0);
  camera.lookAt(5000, 1000, 5000);
  camera.updateMatrixWorld();
  const run = async (ms: number) => {
    for (let at = 0; at < ms; at += 1000) {
      terrain.update(camera, 600);
      await vi.advanceTimersByTimeAsync(1000);
    }
  };
  await run(5000);
  expect(terrain.isBare).toBe(false);
  await run(35_000);
  expect([terrain.isBare, pictures.length]).toEqual([true, 0]);
  isStalled = false;
  await run(120_000);
  expect(terrain.isBare).toBe(false);
  expect(pictures.length).toBeGreaterThan(1);
  expect(new Set(pictures.map(({ url }) => url)).size).toBe(pictures.length);
  expect(pictures.filter(({ close }) => vi.mocked(close).mock.calls.length > 0)).toEqual([]);
  terrain.dispose();
  await vi.advanceTimersByTimeAsync(0);
  expect(pictures.map(({ close }) => vi.mocked(close).mock.calls.length)).toEqual(pictures.map(() => 1));
  vi.restoreAllMocks();
  vi.useRealTimers();
}, 30_000);

it.each([
  ['arrives', 0],
  ['is missing', 404]
])('covers the view with a few shared pictures, then sharpens what shows, when finer detail %s', async (_, detail) => {
  vi.stubGlobal('navigator', { onLine: true });
  const asked: string[] = [];
  const zoomOf = (url: string): number => Number(url.split('/')[3]);
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('heights')) return new Response(null, { status: 404 });
    asked.push(url);
    return detail && zoomOf(url) > 12 ? new Response(null, { status: detail }) : new Response(url);
  });
  vi.stubGlobal('createImageBitmap', async () => ({ close: () => {} }));
  const terrain = new QuadtreeTerrain({
    originLat: 47,
    originLon: 11,
    routeSpanM: 32_000,
    exaggeration: 1,
    maxAnisotropy: 1,
    online: true,
    useTopo: false,
    heightTiles: `https://heights.test/${detail}/{z}/{x}/{y}`,
    imagery: { url: 'https://pictures.test/{z}/{x}/{y}', size: 256, deepest: 17 },
    splitPx: 512,
    fallbackElevation: () => () => 1000
  });
  const camera = new THREE.PerspectiveCamera(52, 0.5, 10, 300_000);
  camera.position.set(0, 4000, 6000);
  camera.lookAt(0, 1000, 0);
  const walk = async (times: number, isDone = () => false) => {
    for (let i = 0; i < times && !isDone(); i++) {
      terrain.update(camera, 865);
      await new Promise(resolve => setTimeout(resolve));
    }
  };
  await walk(500, () => terrain.isCovered);
  expect(asked.length).toBeLessThan(15);
  expect(Math.max(...asked.map(zoomOf))).toBe(10);

  type Shown = Node & { readonly z: number; readonly sat: { readonly z: number } | null };
  const all = (node: Node): readonly Node[] => [node, ...(node.children?.flatMap(all) ?? [])];
  const { roots } = terrain as unknown as { readonly roots: readonly Node[] };
  const shown = () => roots.flatMap(all).filter(({ mesh }) => mesh?.visible) as Shown[];
  const deepest = () => Math.max(...shown().map(({ z }) => z));
  await walk(1);
  expect(deepest()).toBe(12);

  // Ground that a turn brings into view loads whole before it splits.
  const unseen = roots.filter(({ children }) => !children);
  camera.lookAt(0, 1000, 12_000);
  await walk(1);
  expect(unseen.filter(({ children }) => children)).toEqual([]);
  camera.lookAt(0, 1000, 0);

  await walk(300);
  expect(deepest()).toBe(detail ? 12 : 15);
  expect(shown().filter(({ z, sat }) => sat?.z !== z)).toEqual([]);
  terrain.dispose();
}, 10_000);

it('sharpens the view while one of its first pictures stalls', async () => {
  vi.useFakeTimers({ toFake: ['performance'] });
  vi.stubGlobal('navigator', { onLine: true });
  const asked: string[] = [];
  const zoomOf = (url: string): number => Number(url.split('/')[3]);
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('heights')) return new Response(null, { status: 404 });
    asked.push(url);
    const stalled = asked.find(first => zoomOf(first) === 10);
    return url === stalled ? new Promise(() => {}) : new Response(url);
  });
  vi.stubGlobal('createImageBitmap', async () => ({ close: () => {} }));
  const terrain = new QuadtreeTerrain({
    originLat: 47,
    originLon: 11,
    routeSpanM: 32_000,
    exaggeration: 1,
    maxAnisotropy: 1,
    online: true,
    useTopo: false,
    heightTiles: 'https://heights.test/stall/{z}/{x}/{y}',
    imagery: { url: 'https://pictures.test/{z}/{x}/{y}', size: 256, deepest: 17 },
    splitPx: 512,
    fallbackElevation: () => () => 1000
  });
  const camera = new THREE.PerspectiveCamera(52, 0.5, 10, 300_000);
  camera.position.set(0, 4000, 6000);
  camera.lookAt(0, 1000, 0);
  const walk = async (times: number) => {
    for (let i = 0; i < times; i++) {
      terrain.update(camera, 865);
      await new Promise(resolve => setTimeout(resolve));
    }
  };
  await walk(20);
  expect(terrain.isCovered).toBe(false);
  vi.advanceTimersByTime(8_000);
  await walk(100);
  expect(Math.max(...asked.map(zoomOf))).toBe(12);
  terrain.dispose();
  vi.useRealTimers();
}, 10_000);

it.each([
  ['a place from coarse heights, sharp round it', true],
  ['anything else only once all of it is sharp', false]
])('opens %s', async (_, isPlace) => {
  const far: string[] = [];
  const late: (() => void)[] = [];
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('fetch', (url: string) => {
    const [z, x, y] = url.split('/').slice(3).map(Number) as [number, number, number];
    // The place at 47, 11 is in tile 10/543/359.
    if (z < 10 || Math.hypot(x - 543, y - 359) < 1.5) return Promise.resolve(new Response(null, { status: 404 }));
    far.push(url);
    return new Promise(resolve => late.push(() => resolve(new Response(null, { status: 404 }))));
  });
  const terrain = new QuadtreeTerrain({
    originLat: 47, originLon: 11, routeSpanM: 32_000, isPlace, exaggeration: 1, maxAnisotropy: 1, online: true, useTopo: true,
    heightTiles: `https://fill-${isPlace}.test/{z}/{x}/{y}`, splitPx: 360, fallbackElevation: () => () => 1000
  });
  const camera = new THREE.PerspectiveCamera(52, 1, 10, 300_000);
  camera.position.set(0, 4000, 6000);
  camera.lookAt(0, 1000, 0);
  const { roots } = terrain as unknown as { readonly roots: readonly Node[] };
  const walk = async (times: number, isDone = () => false) => {
    for (let i = 0; i < times && !isDone(); i++) {
      terrain.update(camera, 865);
      await new Promise(resolve => setTimeout(resolve));
    }
  };
  await walk(200, () => terrain.isFilled);
  expect(terrain.isFilled).toBe(isPlace);
  if (isPlace) expect(far).toEqual([]);
  await walk(20);
  expect(far.length).toBeGreaterThan(0);
  expect(terrain.isCovered).toBe(false);
  expect(roots.some(isAnyShown)).toBe(true);
  while (!terrain.isCovered && late.length > 0) {
    for (const answer of late.splice(0)) answer();
    await walk(20, () => terrain.isFilled);
    // Anything else is covered by the walk that fills it.
    if (!isPlace) expect(terrain.isCovered).toBe(terrain.isFilled);
    await walk(20);
  }
  expect(terrain.isCovered).toBe(true);
  terrain.dispose();
});

it('reads a height tile that another view brought, where the fallback stood in before', async () => {
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('fetch', async (url: string) => new Response(url.endsWith('/6/33/22') ? 'heights' : null, { status: url.endsWith('/6/33/22') ? 200 : 404 }));
  const open = () =>
    new QuadtreeTerrain({
      originLat: 47, originLon: 11, routeSpanM: 32_000, exaggeration: 1, maxAnisotropy: 1, online: true, useTopo: true,
      heightTiles: 'https://arrive.test/{z}/{x}/{y}', splitPx: 1e9, fallbackElevation: () => () => 1000
    });
  const [idle, loading] = [open(), open()];
  expect(idle.sampleElevationM(47, 11)).toBe(1000);
  const camera = new THREE.PerspectiveCamera(52, 1, 10, 300_000);
  camera.position.set(0, 4000, 6000);
  camera.lookAt(0, 1000, 0);
  loading.update(camera, 865);
  // 47° N is at y 22.89 in zoom 6 tiles, row 0.89 × 511 of 6/33/22, between rows 456 and 457.
  const row = ((1 - Math.log(Math.tan(Math.PI / 4 + (47 * Math.PI) / 360)) / Math.PI) / 2) * 64 - 22;
  await vi.waitFor(() => expect(loading.sampleElevationM(47, 11)).toBeCloseTo(1000 + row * 511, 3));
  expect(idle.sampleElevationM(47, 11)).toBe(loading.sampleElevationM(47, 11));
  expect(idle.knownElevationM(47, 11)).toBe(loading.sampleElevationM(47, 11));
  idle.dispose();
  loading.dispose();
});
