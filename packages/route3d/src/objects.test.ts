import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ROUTE3D_THEME, type Route3DAirspaceZone } from './contract.ts';
import { buildAirspaceGroup } from './objects.ts';

/** Heights of the wall's corners, m, over ground that rises 1,000 m from west to east. */
function wallOf(limits: Pick<Route3DAirspaceZone, 'floorM' | 'ceilingM' | 'floorAgl' | 'ceilingAgl'>, bare = false): readonly number[] {
  const ring = [[0, 0], [1, 0], [1, 1], [0, 0]] as const;
  const { group } = buildAirspaceGroup(
    [{ id: 'z', name: 'Z', kind: 'ctl', rings: [ring], ...limits }],
    (lat, lon, altM) => new THREE.Vector3(lon, altM, lat),
    (_lat, lon) => bare ? null : lon * 1000,
    DEFAULT_ROUTE3D_THEME.airspace
  );
  const wall = group.children[0] as THREE.Mesh | undefined;
  const at = wall?.geometry.getAttribute('position');
  return at ? [0, 1, 2, 3].map(i => at.getY(i)) : [];
}

describe('buildAirspaceGroup', () => {
  it('follows the ground with limits above it, and holds limits above the sea', () => {
    expect(wallOf({ floorM: 0, floorAgl: false, ceilingM: 300, ceilingAgl: true })).toEqual([0, 300, 1000, 1300]);
    expect(wallOf({ floorM: 300, floorAgl: true, ceilingM: 2000, ceilingAgl: false })).toEqual([300, 2000, 1300, 2000]);
  });

  it('holds sea-level limits and omits ground-relative walls until terrain is available', () => {
    const zone = { floorM: 100, floorAgl: false, ceilingM: 300, ceilingAgl: false };
    expect(wallOf(zone, true)).toEqual([100, 300, 100, 300]);
    expect(wallOf({ ...zone, floorAgl: true }, true)).toEqual([]);
    expect(wallOf({ ...zone, ceilingAgl: true }, true)).toEqual([]);
  });

  it('keeps known segments without bridging across a missing ground sample', () => {
    const zone = { id: 'z', name: 'Z', kind: 'ctl', floorM: 300, floorAgl: true, ceilingM: 2800, ceilingAgl: false } as const;
    const { group, partial } = buildAirspaceGroup(
      [{ ...zone, rings: [[[0, 0], [1, 0], [2, 1], [1, 1], [0, 0]]] }],
      (lat, lon, alt) => new THREE.Vector3(lon, alt, lat),
      (_, lon) => lon === 2 ? null : 1800,
      DEFAULT_ROUTE3D_THEME.airspace
    );
    expect(partial).toBe(true);
    const mesh = group.children[0] as THREE.Mesh;
    expect(mesh.geometry.index?.count).toBe(12);
    const positions = mesh.geometry.getAttribute('position');
    expect(Array.from({ length: positions.count }, (_, i) => positions.getY(i))).toEqual([2100,2800,2100,2800,2100,2800,2100,2800]);
  });

  it('draws nothing for a zone that ends below the ground', () => {
    expect(wallOf({ floorM: -200, floorAgl: false, ceilingM: -10, ceilingAgl: false })).toEqual([]);
  });
});
