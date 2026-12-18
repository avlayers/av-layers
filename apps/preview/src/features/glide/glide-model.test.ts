import { describe, expect, it } from 'vitest';
import { clearanceM, glidePath, sinkMs, solveGlide } from './glide-model';

const size = 9, start = 40;
const settings = { size, stepM: 100, extraM: 100, ratio: 10, speedKmh: 36, eastMs: 0, northMs: 0 };
const flat = () => new Float32Array(size * size);
const winds = (low: number, high: number) => ({
  size, stepM: settings.stepM, levels: [0, 100],
  east: new Float32Array([...flat().fill(low), ...flat().fill(high)]), north: new Float32Array(2 * size * size),
  maxWindMs: Math.max(Math.abs(low), Math.abs(high))
});

describe('glide reach', () => {
  it('starts at terrain and loses height over the length of each track', () => {
    const ground = flat().fill(600);
    ground[start] = 1000;
    const { arrival, parent } = solveGlide({ ...settings, ground, extraM: 0 });
    expect(arrival[start]).toBe(0);
    expect(parent[start]).toBe(-1);
    expect(arrival[start + 1]).toBe(390);
    expect(arrival[start + size + 1]).toBeCloseTo(400 - 10 * Math.SQRT2);
    expect(arrival[start + size + 2]).toBeCloseTo(400 - 10 * Math.sqrt(5));
    expect(parent[start + size + 2]).toBe(start);
  });

  it('applies extra sink for the time spent on each leg in wind', () => {
    const input = { ...settings, ground: flat(), extraSinkMs: 0.5 };
    const { arrival } = solveGlide({ ...input, field: winds(6, 6) });
    expect(arrival[start + 1]).toBeCloseTo(100 - 1.5 * 100 / 16);
    expect(arrival[start - 1]).toBeCloseTo(100 - 1.5 * 100 / 4);
    expect(solveGlide(input).arrival[start + 1]).toBeCloseTo(85);
  });

  it('matches a lower ratio only at the airspeed used to convert extra sink', () => {
    const input = { ...settings, ground: flat(), field: winds(3, 3) };
    const withSink = { ...input, ratio: 8, extraSinkMs: 0.5 };
    const withRatio = { ...input, ratio: 10 / 1.75 };
    expect(sinkMs(withSink)).toBe(1.75);
    expect(solveGlide(withSink).arrival).toEqual(solveGlide(withRatio).arrival);
    const fast = (wing: typeof withRatio) => solveGlide({ ...wing, speedKmh: 54 }).arrival[start + 1];
    expect(fast(withSink)).toBeCloseTo(100 - (15 / 8 + 0.5) * 100 / 18);
    expect(fast(withRatio)).toBeCloseTo(100 - (15 / withRatio.ratio) * 100 / 18);
  });

  it('spends airspeed on crosswind and adds the along-track wind', () => {
    const { arrival } = solveGlide({ ...settings, ground: flat(), eastMs: 6 });
    expect(arrival[start + 1]).toBeCloseTo(100 - 100 / 16);
    expect(arrival[start - 1]).toBeCloseTo(100 - 100 / 4);
    expect(arrival[start - size]).toBeCloseTo(100 - 100 / 8);
  });

  it('matches a steady wind and reads the next step at the local height above ground', () => {
    const ground = flat();
    const input = { ...settings, ground };
    const steady = solveGlide({ ...input, eastMs: 6 });
    expect(solveGlide({ ...input, field: winds(6, 6) }).arrival).toEqual(steady.arrival);
    ground[start + 1] = 20;
    const { arrival } = solveGlide({ ...input, field: winds(0, 6) });
    const firstMsl = 100 - 100 / 16, secondWind = 6 * (firstMsl - 20) / 100;
    expect(arrival[start + 1]).toBeCloseTo(firstMsl - 20);
    expect(arrival[start + 2]).toBeCloseTo(firstMsl - 100 / (10 + secondWind));
  });

  it('follows a moving launch through the field and blocks missing wind', () => {
    const field = winds(0, 0), target = start + 1;
    const input = { ...settings, ground: flat(), field, windX: 100, windY: -200 };
    const launch = start + 1 - 2 * size;
    field.maxWindMs = 6;
    field.east[launch + size * size] = 6;
    const reach = solveGlide(input, target);
    expect(reach.arrival[target]).toBeCloseTo(100 - 100 / 16);
    expect(reach.missingWind).toBeUndefined();
    field.east[launch + 1] = NaN;
    const blocked = solveGlide(input, target);
    expect(blocked.missingWind).toBe(true);
    expect(blocked.arrival[target]).toBeNaN();
    expect(blocked.parent[target]).toBe(-1);
  });

  it('blocks a steep step across an entire missing wind layer', () => {
    const ground = flat().fill(750), levels = [10, 20, 100, 250];
    ground[start] = 1000;
    const n = ground.length, east = new Float32Array(n * levels.length);
    const input = { ...settings, ground, extraM: 10, field: { ...winds(0, 0), levels, east, north: east.slice() } };
    expect(solveGlide(input).arrival[start + 1]).toBe(250);
    // A hole beyond the flight must not block the slope at this location.
    east[2 * n] = NaN;
    expect(solveGlide(input).arrival[start + size]).toBe(250);
    east.fill(NaN, 2 * n, 3 * n);
    const gap = solveGlide(input);
    expect(gap.missingWind).toBe(true);
    expect(gap.arrival.filter(Number.isFinite)).toHaveLength(1);
  });

  it('returns the same path for the hour and the whole map in changing wind', () => {
    const field = winds(-4, 6);
    for (let i = 0; i < field.north.length; i++) field.north[i] = (i % size - 4) * 0.75;
    field.maxWindMs = Math.hypot(6, 3);
    const terrain = flat();
    terrain[start + 1] = 95;
    const input = { ...settings, ground: terrain, field };
    const full = solveGlide(input);
    for (let to = 0; to < terrain.length; to++) {
      expect(glidePath(solveGlide(input, to), to)).toEqual(glidePath(full, to));
    }
  });

  it('cannot make progress across or against strong northward drift', () => {
    const { arrival } = solveGlide({ ...settings, ground: flat(), northMs: 12 });
    expect(arrival[start - size]).toBeCloseTo(100 - 100 / 22);
    expect(arrival[start + size]).toBeNaN();
    expect(arrival[start + 1]).toBeNaN();
  });

  it.each([40, 80])('starts down the face even when turning uphill on the %i m grid', stepM => {
    const ground = flat().map((_, i) => 1000 + (i % size - 4) * stepM * 0.3);
    const slope = { ...settings, stepM, extraM: 500, ground };
    for (const eastMs of [-4, 4]) {
      const { parent } = solveGlide({ ...slope, eastMs });
      const path = [];
      for (let i = start + 3; i >= 0; i = parent[i]) path.unshift(i);
      expect(path[0]).toBe(start);
      expect(ground[path[1]]).toBeLessThan(ground[start]);
      if (path[1] === start - 1 && stepM === 40) expect(ground[path[2]]).toBeLessThan(ground[path[1]]);
    }
    const blocked = solveGlide({ ...slope, eastMs: 12 });
    expect(blocked.arrival.filter(Number.isFinite)).toHaveLength(1);
    const field = { ...winds(12, 12), levels: [10, 1000] };
    expect(solveGlide({ ...slope, field }).arrival.filter(Number.isFinite)).toHaveLength(1);
  });

  it('allows both faces of a ridge and ignores metre-scale noise on flat ground', () => {
    const ground = flat().map((_, i) => 1000 - Math.abs(i % size - 4) * 20);
    const { parent } = solveGlide({ ...settings, ground, stepM: 40 });
    expect(parent[start - 1]).toBe(start);
    expect(parent[start + 1]).toBe(start);
    expect(parent[start + size]).not.toBe(start);
    ground.fill(1000);
    ground[start - 1]--;
    expect(solveGlide({ ...settings, ground, stepM: 40 }).parent[start + 1]).toBe(start);
  });

  it('still leaves downhill when the terrain rises again just beyond launch', () => {
    const ground = flat().fill(1010);
    ground[start] = 1000;
    ground[start - 1] = 980;
    const { parent } = solveGlide({ ...settings, ground, stepM: 40 });
    expect(parent[start - 1]).toBe(start);
    expect(parent[start + 1]).not.toBe(start);
  });

  it('routes around a ridge via the gap and stops at a missing pass', () => {
    const ground = flat(), target = start + 2, input = { ...settings, extraM: 200, ground };
    for (let i = 5; i < ground.length; i += size) ground[i] = 200;
    const gap = 5 + size;
    ground[gap] = 0;
    const { arrival, parent } = solveGlide(input);
    expect(arrival[target]).toBeGreaterThan(0);
    expect(solveGlide(input, target).arrival[target]).toBe(arrival[target]);
    // The straight line would arrive at 180 m.
    expect(arrival[target]).toBeLessThan(150);
    for (let i = target; i !== start; i = parent[i]) expect(arrival[parent[i]]).toBeGreaterThan(arrival[i]);
    ground[gap] = NaN;
    const blocked = solveGlide(input);
    expect(blocked.arrival[target]).toBeNaN();
    expect(solveGlide(input, target).arrival[target]).toBeNaN();
    expect(blocked.parent[target]).toBe(-1);
  });

  it('keeps diagonal corners and longer steps inside known terrain', () => {
    const ground = flat().fill(NaN);
    ground[start] = ground[start + size + 1] = ground[start + size + 2] = 0;
    const { arrival } = solveGlide({ ...settings, ground });
    expect(arrival.filter(Number.isFinite)).toHaveLength(1);
    ground[start + 1] = 0;
    expect(solveGlide({ ...settings, ground }).arrival[start + size + 1]).toBe(80);
    ground[start] = NaN;
    expect(solveGlide({ ...settings, ground }).arrival.every(Number.isNaN)).toBe(true);
  });
});

describe('terrain clearance', () => {
  const n = 31, centre = (n * n) >> 1, wide = { size: n, stepM: 100, extraM: 300, ratio: 10, speedKmh: 36, eastMs: 0, northMs: 0 };
  const wall = (height: number) => new Float32Array(n * n).map((_, i) => i % n === 27 ? height : 0);

  it('ramps in with height lost up to the larger of 50 m and Min arrival', () => {
    expect(clearanceM(0, 0)).toBe(0);
    expect(clearanceM(0, 60)).toBe(30);
    expect(clearanceM(0, 400)).toBe(50);
    expect(clearanceM(100, 150)).toBe(75);
    expect(clearanceM(300, 1000)).toBe(300);
  });

  it('paints a ridge reached at 10 or 20 m but flies over it only with the clearance', () => {
    // 1,200 m out the glider is at 180 m.
    for (const [height, ridge, beyond] of [[170, 10, false], [160, 20, false], [125, 55, true]] as const) {
      const { arrival } = solveGlide({ ...wide, minArrival: 0, ground: wall(height) });
      expect(arrival[centre + 12]).toBeCloseTo(ridge, 3);
      expect(Number.isFinite(arrival[centre + 14])).toBe(beyond);
    }
  });

  it('keeps a fan from a 30 % slope at the default wing and margin, but not from 20 %', () => {
    const slope = (grade: number) => new Float32Array(61 * 61).map((_, i) => 2000 - (i % 61) * 40 * grade);
    const defaults = { size: 61, stepM: 40, ratio: 8, speedKmh: 36, extraSinkMs: 0.5, minArrival: 50, eastMs: 0, northMs: 0 };
    for (const extraM of [0, 10]) {
      const steep = solveGlide({ ...defaults, extraM, ground: slope(0.3) }).arrival;
      expect(steep[(61 * 61 >> 1) + 25]).toBeGreaterThan(defaults.minArrival);
    }
    const gentle = solveGlide({ ...defaults, extraM: 10, ground: slope(0.2) }).arrival;
    expect(gentle.filter(m => m >= defaults.minArrival)).toHaveLength(0);
  });

  it('keeps the clearance over every cell each painted path flies over', () => {
    let seed = 11;
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const ground = new Float32Array(n * n).map((_, i) => 600 - Math.hypot(i % n - 15, Math.floor(i / n) - 15) * 18 + random() * 60);
    for (const minArrival of [0, 100]) {
      const input = { ...wide, extraM: 30, minArrival, ground }, startM = ground[centre] + 30;
      const { arrival, parent } = solveGlide(input);
      let painted = 0;
      for (let to = 0; to < arrival.length; to++) {
        if (!(arrival[to] >= minArrival) || to === centre) continue;
        painted++;
        for (let c = parent[to]; c !== centre; c = parent[c]) {
          expect(arrival[c]).toBeGreaterThanOrEqual(clearanceM(minArrival, startM - ground[c] - arrival[c]) - 1e-3);
        }
      }
      expect(painted).toBeGreaterThan(50);
    }
  });
});
