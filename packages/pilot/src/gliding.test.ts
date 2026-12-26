import { describe, expect, it } from 'vitest';
import { ground, KREUZJOCH, sea, square, zoneOn } from '../test/zones.ts';
import type { AirZone } from './airspace.ts';
import type { Reason, Settled, Verdict } from './call/index.ts';
import { distance, metresPerUnit, type Pos } from './geo.ts';
import type { GlideSetup } from './glide.ts';
import { arrivalVerdict, flownSteps, glideCall, glideInWind, glideMap, glideTo, zoneOnWay } from './gliding.ts';
import { kmh, PILOTS, WINGS } from './limits.ts';
import type { Relief } from './relief.ts';

const [x, y] = KREUZJOCH;
const plain: Relief = { at: () => 600 };
const calm = () => [0, 0] as const;
const setup = (alt: number, goalHeight = 0): GlideSetup => ({ alt, wing: WINGS.std, wind: calm, goalHeight });
const map = glideMap(plain, KREUZJOCH, setup(1600, 50))!;
const goal: Pos = [x + 60, y];
const FINE: Settled = { verdict: 'ok', reason: null, soft: false };
type Input = Parameters<typeof glideCall<AirZone>>[1];
/** The call for a goal 50 m above the ground in calm air, with the changes of a test. */
const callOf = (glide: Parameters<typeof glideCall>[0], own: Partial<Input> = {}) =>
  glideCall(glide, { goalHeight: 50, zones: [], hasAllZones: true, landingWind: 0, start: FINE, ...own }, PILOTS.local);

describe('a glide over real distances', () => {
  it('arrives with the height that the wing has left', () => {
    const glide = glideTo(map, goal)!;
    const metres = distance(KREUZJOCH, goal);
    expect(glide.ok).toBe(true);
    expect(glide.arrivalHeight).toBeCloseTo(1000 - metres / 8, -2);
    expect(arrivalVerdict(glide, 50)).toBe('ok');
  });
  it('does not reach the goal against a strong wind', () => {
    const glide = glideTo(map, goal)!;
    const again = glideInWind(map, glide, () => [-9.8, 0]);
    expect(again.ok && again.arrivalHeight >= 50).toBe(false);
    const far = glideTo(map, [x + 400, y]);
    expect(callOf(far)).toMatchObject({ verdict: 'no', reason: 'too-low' });
  });
});

it('ends at its goal in every direction, also with larger cells and in other wind', () => {
  const round = [-1, 0, 1].flatMap(east => [-1, 0, 1].map(south => [east, south] as const)).filter(([a, b]) => a || b);
  for (const [alt, far] of [
    [1600, 55],
    [3000, 160]
  ] as const) {
    const own = glideMap(plain, KREUZJOCH, setup(alt, 50))!;
    for (const [east, south] of round) {
      const to: Pos = [x + east * far, y + south * far];
      const glide = glideTo(own, to)!;
      const again = glideInWind(own, glide, () => [0.1, 0]);
      const height = alt - 600 - distance(KREUZJOCH, to) / 8;
      expect(Math.abs(glide.arrivalHeight - height), `${east},${south} from ${alt} m`).toBeLessThan(25);
      for (const { path, steps, arrivalHeight } of [glide, again]) {
        expect(distance(path[0]!, KREUZJOCH) + distance(path.at(-1)!, to)).toBeLessThan(1);
        expect(distance(steps.at(-1)!.at, to)).toBeLessThan(1);
        expect(Math.abs(arrivalHeight - height)).toBeLessThan(40);
      }
    }
  }
});
it('is drawn up to the ground that it meets', () => {
  const far = glideTo(map, [x + 160, y])!;
  const drawn = (grazes: number) => flownSteps(far, grazes).at(-1)!;
  const { z, ground: below, metres } = drawn(0);
  expect([far.contact !== null, z - below > 0, z - below < 25]).toEqual([true, true, true]);
  expect(drawn(30).metres).toBeGreaterThan(metres);
  expect(drawn(500).metres).toBe(far.contact!.metres);
});

it('has no path to its own start', () => {
  expect([glideTo(map, KREUZJOCH), glideTo(map, [x + 0.05, y])]).toEqual([null, null]);
  expect(glideTo(map, [x + 1, y])!.steps.length).toBeGreaterThan(1);
});

it('has the same range over land below sea level', () => {
  /* the Dead Sea is at −430 m */
  const over = (level: number) => {
    const own = glideMap({ at: () => level }, KREUZJOCH, setup(level + 350, 50))!;
    const { ok, arrivalHeight } = glideTo(own, [x + 15, y])!;
    return [own.reach.area, ok, Math.round(arrivalHeight)];
  };
  expect(over(-430)).toEqual(over(600));
  expect(over(-430)[1]).toBe(true);
});

describe('the grid of a glide', () => {
  const from = (alt: number, relief: Relief = plain, isQuick = false) =>
    glideMap(relief, KREUZJOCH, setup(alt), isQuick);
  const eastOf = (units: number): Pos => [x + units, y];
  it('has larger cells from high up and while the start is dragged', () => {
    const cells = (alt: number, isQuick = false) => from(alt, plain, isQuick)!.cell;
    expect([cells(1600), cells(3000), cells(5000)]).toEqual([2, 4, 8]);
    expect([cells(1600, true), cells(3000, true)]).toEqual([4, 8]);
    expect(glideTo(from(3000)!, eastOf(250))!.ok).toBe(true);
    expect(glideTo(from(1600)!, eastOf(250))).toBeNull();
  });
  it('treats unknown ground as a wall', () => {
    const known: Relief = { at: at => (at < x + 50 ? 600 : null) };
    expect([40, 60].map(units => glideTo(from(1600, known)!, eastOf(units))!.ok)).toEqual([true, false]);
    expect(from(1600, { at: () => null })).toBeNull();
  });
  it('includes ridges narrower than a cell', () => {
    const narrow: Relief = { at: at => (at > x + 30.4 && at < x + 31.6 ? 3000 : 600) };
    const { reach, side } = from(1600, narrow)!;
    const inReach = (cells: number): boolean => reach.height[side * (2 * side + 1) + side + cells]! > 0;
    expect([14, 17].map(inReach)).toEqual([true, false]);
  });
  it('needs more height over a ridge on a straight line than on a path of the search', () => {
    /* 30 m above a ridge at 2 km: half of the clearance of the search */
    const relief: Relief = { at: at => (Math.abs(at - x - 30) < 1 ? 1290 : 600) };
    const line = { ...glideTo(from(1600)!, goal)!, path: [KREUZJOCH, goal] };
    const again = (isFound: boolean) => glideInWind({ ...map, relief }, { ...line, isFound }, () => [0.01, 0]);
    expect([again(true).lowest!.height > 25, again(true).lowest!.height < 50]).toEqual([true, true]);
    expect([again(true).ok, again(false).ok]).toEqual([true, false]);
  });
  it('reports the lowest point and the point of contact', () => {
    /* a hill at 30 units, 2.2 km: the wing is still 1,320 m high there */
    const hill = (top: number): Relief => ({ at: (at, up) => (Math.hypot(at - x - 30, up - y) < 3 ? top : 600) });
    const east = (at: Pos | undefined): number => Math.round((at?.[0] ?? 0) - x);
    const over = glideTo(from(1600, hill(900))!, goal)!;
    expect([over.ok, east(over.lowest?.at), over.lowest!.at[1]]).toEqual([true, 32, y]);
    const wall: Relief = { at: at => (Math.abs(at - x - 30) < 3 ? 1400 : 600) };
    const into = glideTo({ ...map, relief: wall }, goal)!;
    expect([into.ok, east(into.contact?.at)]).toEqual([false, 27]);
  });
  it('has a contact also on the last 500 m, where it may be low', () => {
    /* a wall 200 m before the goal, higher than the wing */
    const wall: Relief = { at: at => (Math.abs(at - goal[0] + 3) < 1 ? 1400 : 600) };
    const glide = glideTo({ ...map, relief: wall }, goal)!;
    expect([glide.ok, glide.isLow, glide.contact !== null]).toEqual([false, false, true]);
  });
  it('sinks by a limited height in a wind that is stronger than the airspeed', () => {
    const { arrivalHeight, metres } = glideInWind(map, glideTo(map, goal)!, () => [-20, 0]);
    expect(arrivalHeight).toBeCloseTo(1000 - 2 * metres, 0);
  });
  it('can be flown again along the same path', () => {
    const wall: Relief = { at: (at, up) => (Math.abs(at - x - 20) < 4 && up > y - 12 ? 2500 : 600) };
    const round = glideTo(from(1600, wall)!, eastOf(40))!;
    expect([round.ok, round.path.length > 2]).toEqual([true, true]);
    expect(glideInWind(from(1600, wall)!, round, calm).arrivalHeight).toBeCloseTo(round.arrivalHeight, 6);
  });
});

describe('leaving a launch', () => {
  /** Metres east of the launch. */
  const eastOf = (at: number): number => (at - x) * metresPerUnit(y);
  const east = (metres: number): Pos => [x + metres / metresPerUnit(y), y];
  const from = (height: (metresEast: number) => number, to: number) => {
    const relief: Relief = { at: at => height(eastOf(at)) };
    return glideTo(glideMap(relief, KREUZJOCH, setup(height(0) + 10))!, east(to))!;
  };
  /* a slope to both sides of a ridge that is 40 m above the launch, 200 m to the west */
  const ridge = (metres: number): number => 1640 - Math.abs(metres + 200) * 0.2;
  it('tolerates a position slightly behind the edge', () => {
    const edge = (metres: number): number => (metres < 250 ? 1600 : 1600 - (metres - 250) * 0.4);
    expect(from(edge, 2500).ok).toBe(true);
  });
  it('is not possible through the hill behind it', () => {
    expect(from(ridge, 2500).ok).toBe(true);
    expect(from(ridge, -2500).ok).toBe(false);
  });
});

describe('the call of a glide', () => {
  it('compares the arrival height with the least height at the goal', () => {
    const glide = glideTo(map, goal)!;
    const left = (more: number) => arrivalVerdict({ ...glide, arrivalHeight: 50 + more }, 50);
    expect([left(-1), left(0), left(99), left(100)]).toEqual(['no', 'care', 'care', 'ok']);
    expect(callOf({ ...glide, arrivalHeight: 60 })).toMatchObject({
      verdict: 'care',
      reason: 'just'
    });
  });
  it('is never better than the call of the launch', () => {
    const glide = glideTo(map, goal);
    const from = (verdict: Verdict, reason: Reason | null = null) => {
      const said = callOf(glide, { start: { verdict, reason, soft: verdict === 'unknown' } });
      return [said.verdict, said.reason];
    };
    expect([from('ok'), from('care', 'gust'), from('unknown', 'missing'), from('no', 'storm')]).toEqual([
      ['ok', null],
      ['care', 'gust'],
      ['unknown', 'missing'],
      ['no', 'storm']
    ]);
    expect(from('unknown')[0]).toBe('unknown');
  });
  it('is unsure if the start or the airspace is not fully known', () => {
    const glide = glideTo(map, goal);
    const unsure = { verdict: 'ok', soft: true };
    expect(callOf(glide, { hasAllZones: false })).toMatchObject({ ...unsure, reason: 'air-unchecked' });
    const start = { ...FINE, reason: 'lee-unchecked', soft: true } as const;
    expect(callOf(glide, { start })).toMatchObject(start);
  });
  it('includes the wind at the goal if the wing lands there', () => {
    const glide = glideTo(map, goal);
    const { land } = PILOTS.local;
    const said = (landingWind: number | null, goalHeight = 50) => {
      const { verdict, reason, soft } = callOf(glide, { landingWind, goalHeight });
      return [verdict, reason, soft];
    };
    expect([said(land), said(land + kmh(2)), said(land * 2), said(null)]).toEqual([
      ['ok', null, false],
      ['care', 'landing', false],
      ['no', 'landing-far', false],
      ['ok', 'landing-unchecked', true]
    ]);
    expect(said(land * 2, 300)).toEqual(['ok', null, false]);
  });
  it('warns of airspace on the path', () => {
    const line = glideTo(map, goal)!;
    const zone = zoneOn(square([x + 30, y], 8));
    const met = (change: Partial<AirZone> = {}) => zoneOnWay(line, [{ ...zone, ...change }], true);
    expect(met()).toEqual(zone);
    expect(met({ floor: sea(2500) })).toBeNull();
    expect(met({ kind: 'notice' })).toBeNull();
    /* the wing passes 1,000 to 700 m above the plain at 600 m */
    expect(met({ ceiling: ground(300) })).toBeNull();
    expect(met({ ceiling: ground(1000) })).not.toBeNull();
  });
  it('includes the airspace between the goal and the ground if the wing lands there', () => {
    const line = glideTo(map, goal)!;
    const height = line.arrivalHeight;
    const under = zoneOn(square(goal, 1), { ceiling: ground(Math.round(height) - 100), kind: 'nogo' });
    expect([zoneOnWay(line, [under], true), zoneOnWay(line, [under], false)]).toEqual([under, null]);
    const said = (goalHeight: number) => callOf(line, { goalHeight, zones: [under] });
    expect([said(299), said(300)]).toMatchObject([
      { verdict: 'no', reason: 'airspace', zone: under },
      { verdict: 'ok', reason: null, zone: null }
    ]);
  });
  it('has no airspace if the ground is in the way', () => {
    const wall: Relief = { at: at => (Math.abs(at - x - 30) < 3 ? 1400 : 600) };
    const closed = zoneOn(square([x + 15, y], 4), { kind: 'nogo' });
    const said = callOf(glideTo({ ...map, relief: wall }, goal), { zones: [closed] });
    expect(said).toMatchObject({ verdict: 'no', reason: 'terrain', zone: null });
  });
  it('is a no for a closed zone behind an open one', () => {
    const line = glideTo(map, goal)!;
    const open = zoneOn(square([x + 15, y], 4));
    const closed = zoneOn(square([x + 40, y], 4), { name: 'R', kind: 'nogo' });
    const start = { verdict: 'unknown', reason: 'missing', soft: true } as const;
    expect(callOf(line, { zones: [open, closed], start })).toEqual({
      verdict: 'no',
      reason: 'airspace',
      soft: false,
      zone: closed
    });
    expect(callOf(line, { zones: [open] })).toEqual({ verdict: 'care', reason: 'airspace', soft: false, zone: open });
  });
});

describe('a ridge that is higher between the cells of the search than in them', () => {
  /** The wing is 70 m above the cells of the ridge 1.5 km away, and at the height of its crest. It ends some units to the north. */
  const crest = (end: number, top: number, cells = 1345): Relief => ({
    at(a, b) {
      const [east, north] = [a - x, y - b];
      if (east < 19 || east > 23 || north > end) return 600;
      const isBetween = Math.abs(((east + 1) % 2) - 1) > 0.8;
      return isBetween ? top : cells;
    }
  });
  const over = (end: number, top?: number, cells?: number) =>
    glideTo(glideMap(crest(end, top ?? 1415, cells), KREUZJOCH, setup(1600, 50))!, goal)!;
  it('is flown around with a second search', () => {
    const glide = over(16);
    expect([glide.ok, glide.path.length > 2]).toEqual([true, true]);
    expect(callOf(glide).verdict).toBe('ok');
    /* also if its cells are 115 m below its crest */
    expect(over(16, 1415, 1300).ok).toBe(true);
  });
  it('is a reason of its own without a way around', () => {
    const glide = over(1000);
    expect([glide.ok, glide.isFound, glide.arrivalHeight > 300]).toEqual([false, true, true]);
    expect(callOf(glide)).toMatchObject({ verdict: 'no', reason: 'terrain' });
    expect(callOf(glideTo(map, [x + 400, y])).reason).toBe('too-low');
  });
  it('is a care if the wing passes it below the least height', () => {
    const glide = over(1000, 1355);
    expect(glide.lowest!.height).toBeCloseTo(35, -1);
    expect(callOf(glide)).toMatchObject({ verdict: 'care', reason: 'just' });
    /* the way around has enough height */
    expect(callOf(over(16, 1355)).verdict).toBe('ok');
  });
});
