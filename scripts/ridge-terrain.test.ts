import { describe, expect, it } from 'vitest';
import type { Site } from '../apps/preview/src/features/sites/site-catalog';
import { demFaces, faceBearings, RIDGE_OFFSETS_M } from './ridge-terrain';

/** Heights at the samples from `z(east m, north m)`. */
const ground = (z: (x: number, y: number) => number) => RIDGE_OFFSETS_M.map(([east, north]) => z(east, north));
/** The faces a launch with `site` sectors keeps, with their bearings; null for none. */
const ridgeFromHeights = (heights: ArrayLike<number>, site: Pick<Site, 'wind' | 'windEstimated'> = {}) => {
  const faces = demFaces(heights), kept = faces.map(face => faceBearings([face], site)[0]);
  const out = faces.flatMap((face, i) => kept[i] === undefined ? [] : [{ ...face, alphaDeg: kept[i] }]);
  return out.length ? { coast: out.some(face => face.coast), faces: out } : null;
};
const slope = (deg: number) => Math.tan(deg * Math.PI / 180);
/** A west-facing escarpment: `top` m on the crest line 10 m west of the pin, falling at `deg` to `base`. */
const westFace = (relief: number, deg = 30, base = 0) => (x: number) => base + Math.max(0, Math.min(relief, relief + (x + 10) * slope(deg)));
/** An escarpment facing `alpha`: `relief` m on the crest line 10 m out from the pin, falling at `deg` to `base`. */
const face = (alpha: number, relief: number, deg = 30, base = 0) => (x: number, y: number) =>
  base + Math.max(0, Math.min(relief, relief - (x * Math.sin(alpha * Math.PI / 180) + y * Math.cos(alpha * Math.PI / 180) - 10) * slope(deg)));
/** Heights 100 m at the pin, and 100 m less `fall(bearing°)` on every ring. */
const byBearing = (fall: (deg: number) => number) => [100, ...Array.from({ length: 36 }, (_, k) => Array.from({ length: 15 }, () => 100 - fall(k * 10))).flat()];
const W_GOOD = 2 << 12 | 1 << 10 | 1 << 14;

describe('demFaces and faceBearings', () => {
  it('reads a coastal escarpment: face, relief and sea', () => {
    const ridge = ridgeFromHeights(ground(westFace(100)));
    expect(ridge).toMatchObject({ coast: true });
    expect(ridge!.faces).toHaveLength(1);
    expect(ridge!.faces[0]!.alphaDeg).toBeCloseTo(270, 0);
    expect(ridge!.faces[0]!.reliefM).toBeCloseTo(100, 0);
    expect(ridgeFromHeights(ground(westFace(100, 30, 200)))?.coast).toBe(false);
  });

  it('keeps both faces of a knife-edge, each with its own bearing', () => {
    const ridge = ridgeFromHeights(ground(x => Math.max(100, 200 - Math.abs(x) * slope(30))));
    expect(ridge!.faces.map(face => Math.round(face.alphaDeg)).sort((a, b) => a - b)).toEqual([90, 270]);
    // A lower east face counts while it falls half as far as the west one.
    const uneven = ridgeFromHeights(ground(x => Math.max(x > 0 ? 110 : 0, 200 - Math.abs(x) * slope(30))));
    expect(uneven!.faces.map(face => Math.round(face.reliefM)).sort((a, b) => a - b)).toEqual([90, 200]);
  });

  it('reads two lobes 120° apart or more as faces, and gives none for a corner, three lobes or a wide one', () => {
    const lobe = (...centres: number[]) => (deg: number) => centres.some(c => Math.abs(((deg - c) % 360 + 540) % 360 - 180) <= 20) ? 80 : 0;
    expect(ridgeFromHeights(byBearing(lobe(0, 180)))!.faces.map(face => Math.round(face.alphaDeg) % 360).sort((a, b) => a - b)).toEqual([0, 180]);
    expect(ridgeFromHeights(byBearing(lobe(0, 130)))!.faces).toHaveLength(2);
    expect(ridgeFromHeights(byBearing(lobe(0, 90)))).toBeNull();
    expect(ridgeFromHeights(byBearing(lobe(0, 120, 240)))).toBeNull();
    expect(ridgeFromHeights(byBearing(deg => deg <= 170 ? 80 : 0))).not.toBeNull();
    expect(ridgeFromHeights(byBearing(deg => deg <= 250 ? 80 : 0))).toBeNull();
  });

  it('needs a face of 8° or more', () => {
    expect(ridgeFromHeights(ground(westFace(100, 80)))).not.toBeNull();
    expect(ridgeFromHeights(ground(face(270, 100, 7)))).toBeNull();
  });

  it.each([
    ['a cone', (x: number, y: number) => Math.max(50, 200 - Math.hypot(x, y) * 0.3)],
    ['flat ground', () => 120],
    ['relief over 400 m', westFace(450, 45)],
    ['relief under 30 m', westFace(25)],
    ['a slope under 8°', westFace(100, 6)],
    ['a pin 110 m below a 300 m crest', (x: number) => westFace(300)(x - 200)],
    ['ground rising on behind the crest (mid-slope mountain launch)', (x: number) => westFace(100)(x) + Math.max(0, x - 300) * 0.1]
  ])('gives no ridge for %s', (_, z) => {
    expect(ridgeFromHeights(ground(z))).toBeNull();
  });

  it('keeps the bounds of the scope', () => {
    expect(ridgeFromHeights(ground(westFace(380, 45)))).not.toBeNull();
    expect(ridgeFromHeights(ground(westFace(35)))).not.toBeNull();
    expect(ridgeFromHeights(ground(westFace(100, 10)))).not.toBeNull();
    expect(ridgeFromHeights(ground(x => westFace(100)(x - 60)))).not.toBeNull();
    expect(ridgeFromHeights(ground(x => westFace(100)(x) + Math.max(0, x - 300) * 0.03))).not.toBeNull();
  });

  it('clamps a face outside the sourced sectors to the nearest edge and drops one beyond 45°', () => {
    const heights = ground(westFace(100));
    expect(ridgeFromHeights(ground(face(260, 100)), { wind: W_GOOD })!.faces[0]!.alphaDeg).toBeCloseTo(260, 0);
    expect(ridgeFromHeights(heights, { wind: 2 << 14 })!.faces[0]!.alphaDeg).toBe(292.5);
    expect(ridgeFromHeights(heights, { wind: 2 << 10 })!.faces[0]!.alphaDeg).toBe(247.5);
    expect(ridgeFromHeights(heights, { wind: 2 })).toBeNull();
    expect(ridgeFromHeights(heights, { wind: 2, windEstimated: true })!.faces[0]!.alphaDeg).toBeCloseTo(270, 0);
    expect(ridgeFromHeights(heights, { wind: 0xaaaa })!.faces[0]!.alphaDeg).toBeCloseTo(270, 0);
  });

  it('reads only the faces left with heights, and needs the pin', () => {
    const heights = ground(x => Math.max(100, 200 - Math.abs(x) * slope(30)));
    const faces = ridgeFromHeights(heights.map((z, i) => { const [east, north] = RIDGE_OFFSETS_M[i]!; return east > 1 && Math.hypot(east, north) > 300 ? Number.NaN : z; }))!.faces;
    expect(faces.map(face => Math.round(face.alphaDeg))).toEqual([270]);
    expect(ridgeFromHeights([Number.NaN, ...heights.slice(1)])).toBeNull();
    expect(ridgeFromHeights(heights.slice(1))).toBeNull();
  });
});

describe('demFaces', () => {
  it('keeps each face\'s coast, so a launch\'s sectors can pick its faces later', () => {
    const faces = demFaces(ground(x => Math.max(x > 0 ? 110 : 0, 200 - Math.abs(x) * slope(30))));
    expect(faces.map(face => [Math.round(face.demDeg), face.coast]).sort()).toEqual([[270, true], [90, false]].sort());
    expect(faceBearings(faces, { wind: 2 << 12 })).toEqual([expect.closeTo(270, 0)]);
    expect(faceBearings(faces, { wind: 2 << 4 })).toEqual([expect.closeTo(90, 0)]);
    expect(demFaces(ground(() => 120))).toEqual([]);
  });

  it('places the samples on the rings', () => {
    const [east, north] = RIDGE_OFFSETS_M[1 + 9 * 15 + 14]!;
    expect([east, north]).toEqual([expect.closeTo(1000, 6), expect.closeTo(0, 6)]);
  });
});
