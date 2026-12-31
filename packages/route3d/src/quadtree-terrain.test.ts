import * as THREE from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QuadtreeTerrain } from './quadtree-terrain.ts';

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
    terrain.update(camera, target, 600);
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
      originLat: 47, originLon: 11, routeSpanM: 32_000, online: false, useTopo: true, heightTiles, splitPx: 1e9,
      fallbackElevation: () => () => 1000, onChange
    });
    const camera = new THREE.PerspectiveCamera(75, 1, 10, 300_000);
    camera.position.set(0, 3000, 0);
    camera.lookAt(5000, 1000, 5000);
    camera.updateMatrixWorld();
    for (let i = 0; i < 3; i++) terrain.update(camera, new THREE.Vector3(), 600);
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
    originLat: 47, originLon: 11, routeSpanM: 32_000, online: false, useTopo: true, heightTiles: 'https://stalled.test/{z}/{x}/{y}', splitPx: 360, fallbackElevation: () => null
  });
  const camera = new THREE.PerspectiveCamera(75, 1, 10, 300_000);
  camera.position.set(0, 3000, 0);
  camera.updateMatrixWorld();
  const isCoveredAfter = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    terrain.update(camera, new THREE.Vector3(5000, 1000, 5000), 600);
    return terrain.isCovered;
  };
  expect([await isCoveredAfter(0), await isCoveredAfter(1000), await isCoveredAfter(10_000)]).toEqual([false, false, true]);
  terrain.dispose();
  vi.useRealTimers();
});
