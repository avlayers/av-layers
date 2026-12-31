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
    splitPx: 360,
    fallbackElevation: () => () => 1000
  });
  const roots = (terrain as unknown as { readonly roots: readonly Node[] }).roots;
  const camera = new THREE.PerspectiveCamera(75, 1, 10, 300_000);
  let seed = 3;
  const random = (): number => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const target = new THREE.Vector3();
  let checked = 0;
  for (let step = 0; step < 300; step++) {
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
  expect(checked).toBeGreaterThan(1000);
  terrain.dispose();
});
