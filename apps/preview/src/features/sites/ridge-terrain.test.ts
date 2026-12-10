import { afterEach, describe, expect, it, vi } from 'vitest';
import { METRES_PER_DEGREE } from '../map/mercator';
import { ridgeFromHeights, ridgeSampleMask, ridgeSamplePoints, ridgeTerrain } from './ridge-terrain';

const groundAlong = vi.fn(async (points: readonly unknown[]) => new Float32Array(points.length).fill(100));
vi.mock('../route/route-ground', () => ({ groundAlong, groundPixels: (points: readonly unknown[]) => points.map(() => ({ key: '11/0/0', x: 0, y: 0 })) }));

const center = { lat: 33, lon: -117 }, points = ridgeSamplePoints(center), cos = Math.cos(33 * Math.PI / 180);
/** Heights at the sample points from `z(east m, north m)`. */
const ground = (z: (x: number, y: number) => number) => points.map(p => z((p.lon - center.lon) * METRES_PER_DEGREE * cos, (p.lat - center.lat) * METRES_PER_DEGREE));
const slope = (deg: number) => Math.tan(deg * Math.PI / 180);
/** A west-facing escarpment: `top` m on the crest line 10 m west of the pin, falling at `deg` to `base`. */
const westFace = (relief: number, deg = 30, base = 0) => (x: number) => base + Math.max(0, Math.min(relief, relief + (x + 10) * slope(deg)));
/** An escarpment facing `alpha`: `relief` m on the crest line 10 m out from the pin, falling at `deg` to `base`. */
const face = (alpha: number, relief: number, deg = 30, base = 0) => (x: number, y: number) =>
  base + Math.max(0, Math.min(relief, relief - (x * Math.sin(alpha * Math.PI / 180) + y * Math.cos(alpha * Math.PI / 180) - 10) * slope(deg)));
/** Heights 100 m at the pin, and 100 m less `fall(bearing°)` on every ring. */
const byBearing = (fall: (deg: number) => number) => [100, ...Array.from({ length: 36 }, (_, k) => Array.from({ length: 15 }, () => 100 - fall(k * 10))).flat()];
const W_GOOD = 2 << 12 | 1 << 10 | 1 << 14;

describe('ridgeFromHeights', () => {
  it('reads a coastal escarpment: face, slope, relief, crest and sea', () => {
    const ridge = ridgeFromHeights(ground(westFace(100)));
    expect(ridge).toMatchObject({ zc: 100, coast: true });
    expect(ridge!.faces).toHaveLength(1);
    expect(ridge!.faces[0]!.alphaDeg).toBeCloseTo(270, 0);
    expect(ridge!.faces[0]!.reliefM).toBeCloseTo(100, 0);
    expect(Math.abs(ridge!.faces[0]!.thetaDeg - 30)).toBeLessThan(3);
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

  it('reads the slope down to 70% of the relief', () => {
    expect(ridgeFromHeights(ground(westFace(100, 80)))!.faces[0]!.thetaDeg).toBeGreaterThan(60);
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
    const mask = ridgeSampleMask(points.map(p => p.lon < center.lon + 400 / (METRES_PER_DEGREE * cos) ? `w${p.lat > center.lat}` : `e${p.lat > center.lat}`), { wind: W_GOOD })!;
    const faces = ridgeFromHeights(heights.map((z, i) => mask[i] ? z : Number.NaN))!.faces;
    expect(faces.map(face => Math.round(face.alphaDeg))).toEqual([270]);
    expect(ridgeFromHeights([Number.NaN, ...heights.slice(1)])).toBeNull();
    expect(ridgeFromHeights(heights.slice(1))).toBeNull();
  });
});

describe('ridgeSampleMask', () => {
  const quadrant = (eastM: number) => points.map(p => `${p.lon > center.lon + eastM / (METRES_PER_DEGREE * cos)}${p.lat > center.lat}`);
  it('reads the whole disc on two tiles, else the face half and 300 m behind, else nothing', () => {
    expect([...ridgeSampleMask(points.map(p => `${p.lat > center.lat}`), {})!].every(Boolean)).toBe(true);
    const mask = ridgeSampleMask(quadrant(400), { wind: W_GOOD })!;
    expect(mask.reduce((a, b) => a + b, 0)).toBe(1 + 19 * 15 + 17 * 6);
    expect(ridgeSampleMask(quadrant(400), {})).toBeNull();
    expect(ridgeSampleMask(quadrant(200), { wind: W_GOOD })).toBeNull();
  });
});

describe('ridgeTerrain', () => {
  afterEach(() => { groundAlong.mockClear(); vi.unstubAllGlobals(); });

  it('reads no ground for closed, hang-glider and ground-handling launches, or on Save-Data', async () => {
    for (const name of ['Fort Funston (no PG)', 'Hill (HG)', 'Cliff (Closed)', 'Dune (Groundhandling only)', 'Dune (Gnd Handling only)']) {
      expect(await ridgeTerrain({ name, lat: 10, lon: 10 }, new AbortController().signal)).toBeNull();
    }
    vi.stubGlobal('navigator', { connection: { saveData: true } });
    expect(await ridgeTerrain({ name: 'Torrey', lat: 11, lon: 11 }, new AbortController().signal)).toBeNull();
    expect(groundAlong).not.toHaveBeenCalled();
  });

  it('reads a spot once per session, null results too', async () => {
    const site = { name: 'Flat', lat: 12, lon: 12 }, signal = new AbortController().signal;
    expect(await ridgeTerrain(site, signal)).toBeNull();
    expect(await ridgeTerrain(site, signal)).toBeNull();
    expect(groundAlong).toHaveBeenCalledTimes(1);
    expect(groundAlong.mock.calls[0]![0]).toHaveLength(points.length);
  });

  it('reads a spot again after an unread or aborted read', async () => {
    const site = { name: 'Offline', lat: 13, lon: 13 }, signal = new AbortController().signal;
    groundAlong.mockImplementationOnce(async points => new Float32Array(points.length).fill(Number.NaN));
    expect(await ridgeTerrain(site, signal)).toBeNull();
    const aborted = new AbortController();
    aborted.abort();
    expect(await ridgeTerrain(site, aborted.signal)).toBeNull();
    expect(await ridgeTerrain(site, signal)).toBeNull();
    expect(groundAlong).toHaveBeenCalledTimes(3);
  });
});
