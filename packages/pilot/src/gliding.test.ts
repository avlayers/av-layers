import { describe, expect, it } from 'vitest';
import { ground, KREUZJOCH, sea, square, zoneOn } from '../test/zones.ts';
import type { Reason, Settled, Verdict } from './call/index.ts';
import { distance, metresPerUnit, type Pos } from './geo.ts';
import { glideAgain, glideCall, glideMap, glideTo, margin, zoneOnWay } from './gliding.ts';
import { WINGS } from './limits.ts';
import type { Relief } from './relief.ts';

const [x, y] = KREUZJOCH;
const plain: Relief = { at: () => 600 };
const map = glideMap(plain, KREUZJOCH, 1600, WINGS.std, () => [0, 0], 50)!;
const goal: Pos = [x + 60, y];
const FINE: Settled = { verdict: 'ok', reason: null, soft: false };

describe('a glide over real distances', () => {
  it('arrives with the height the wing leaves', () => {
    const glide = glideTo(map, goal)!;
    const metres = distance(KREUZJOCH, goal);
    expect(glide.ok).toBe(true);
    expect(glide.arrive).toBeCloseTo(1000 - metres / 8, -2);
    expect(margin(glide, 50)).toBe('ok');
  });
  it('does not get there against a strong wind', () => {
    const glide = glideTo(map, goal)!;
    const again = glideAgain(map, glide, () => [-9.8, 0]);
    expect(again.ok && again.arrive >= 50).toBe(false);
    const far = glideTo(map, [x + 400, y]);
    expect(glideCall(far, 50, null, FINE)).toMatchObject({ verdict: 'no', reason: 'too-low' });
  });
});

it('has no line to where it starts', () => {
  expect([glideTo(map, KREUZJOCH), glideTo(map, [x + 0.05, y])]).toEqual([null, null]);
  expect(glideTo(map, [x + 1, y])!.steps.length).toBeGreaterThan(1);
});

it('reaches as far over land under the sea as over any other', () => {
  /* the Dead Sea lies at -430 m */
  const over = (level: number) => {
    const own = glideMap({ at: () => level }, KREUZJOCH, level + 350, WINGS.std, () => [0, 0], 50)!;
    const { ok, arrive } = glideTo(own, [x + 15, y])!;
    return [own.reach.area, ok, Math.round(arrive)];
  };
  expect(over(-430)).toEqual(over(600));
  expect(over(-430)[1]).toBe(true);
});

describe('how far it looks', () => {
  const calm = () => [0, 0] as const;
  const from = (alt: number, relief: Relief = plain, isQuick = false) =>
    glideMap(relief, KREUZJOCH, alt, WINGS.std, calm, 0, isQuick);
  const eastOf = (units: number): Pos => [x + units, y];
  it('takes bigger cells from high up, and while a finger moves the start', () => {
    const cells = (alt: number, isQuick = false) => from(alt, plain, isQuick)!.cell;
    expect([cells(1600), cells(3000), cells(5000)]).toEqual([2, 4, 8]);
    expect([cells(1600, true), cells(3000, true)]).toEqual([4, 8]);
    expect(glideTo(from(3000)!, eastOf(250))!.ok).toBe(true);
    expect(glideTo(from(1600)!, eastOf(250))).toBeNull();
  });
  it('promises nothing beyond ground it does not know', () => {
    const known: Relief = { at: at => (at < x + 50 ? 600 : null) };
    expect([40, 60].map(units => glideTo(from(1600, known)!, eastOf(units))!.ok)).toEqual([true, false]);
    expect(from(1600, { at: () => null })).toBeNull();
  });
  it('sees a ridge that is narrower than its cells', () => {
    const narrow: Relief = { at: at => (at > x + 30.4 && at < x + 31.6 ? 3000 : 600) };
    const { reach, side } = from(1600, narrow)!;
    const inReach = (cells: number): boolean => reach.height[side * (2 * side + 1) + side + cells]! > 0;
    expect([14, 17].map(inReach)).toEqual([true, false]);
  });
  it('keeps more height over a ridge on a line it did not find', () => {
    /* 30 m over a ridge 2 km on: half of what the search keeps there */
    const relief: Relief = { at: at => (Math.abs(at - x - 30) < 1 ? 1290 : 600) };
    const line = { ...glideTo(from(1600)!, goal)!, path: [KREUZJOCH, goal] };
    const again = (isFound: boolean) => glideAgain({ ...map, relief }, { ...line, isFound }, () => [0.01, 0]);
    expect([again(true).low!.height > 25, again(true).low!.height < 50]).toEqual([true, true]);
    expect([again(true).ok, again(false).ok]).toEqual([true, false]);
  });
  it('says where it comes low, and where it ends', () => {
    /* a hill 30 units, 2.2 km, on: the wing is still 1,320 m high there */
    const hill = (top: number): Relief => ({ at: (at, up) => (Math.hypot(at - x - 30, up - y) < 3 ? top : 600) });
    const east = (at: Pos | undefined): number => Math.round((at?.[0] ?? 0) - x);
    const over = glideTo(from(1600, hill(900))!, goal)!;
    expect([over.ok, east(over.low?.at), over.low!.at[1]]).toEqual([true, 32, y]);
    const into = glideTo({ ...map, relief: hill(1400) }, goal)!;
    expect([into.ok, east(into.hit?.at)]).toEqual([false, 27]);
  });
  it('flies the same bends again', () => {
    const wall: Relief = { at: (at, up) => (Math.abs(at - x - 20) < 4 && up > y - 12 ? 2500 : 600) };
    const round = glideTo(from(1600, wall)!, eastOf(40))!;
    expect([round.ok, round.path.length > 2]).toEqual([true, true]);
    expect(glideAgain(from(1600, wall)!, round, calm).arrive).toBeCloseTo(round.arrive, 6);
  });
});

describe('leaving a launch', () => {
  /** Metres east of the launch. */
  const eastOf = (at: number): number => (at - x) * metresPerUnit(y);
  const east = (metres: number): Pos => [x + metres / metresPerUnit(y), y];
  const from = (height: (metresEast: number) => number, to: number) => {
    const relief: Relief = { at: at => height(eastOf(at)) };
    return glideTo(
      glideMap(relief, KREUZJOCH, height(0) + 10, WINGS.std, () => [0, 0], 0)!,
      east(to)
    )!;
  };
  /* a slope that falls to both sides of a ridge 40 m over the launch, 200 m to the west */
  const ridge = (metres: number): number => 1640 - Math.abs(metres + 200) * 0.2;
  it('forgives a map that puts it a little behind the edge', () => {
    const edge = (metres: number): number => (metres < 250 ? 1600 : 1600 - (metres - 250) * 0.4);
    expect(from(edge, 2500).ok).toBe(true);
  });
  it('does not go through the hill behind it', () => {
    expect(from(ridge, 2500).ok).toBe(true);
    expect(from(ridge, -2500).ok).toBe(false);
  });
});

describe('the call on a glide', () => {
  it('counts the height that is left over the height to keep', () => {
    const glide = glideTo(map, goal)!;
    const left = (more: number) => margin({ ...glide, arrive: 50 + more }, 50);
    expect([left(-1), left(0), left(99), left(100)]).toEqual(['no', 'care', 'care', 'ok']);
    expect(glideCall({ ...glide, arrive: 60 }, 50, null, FINE)).toMatchObject({ verdict: 'care', reason: 'just' });
  });
  it('never says more than the launch it starts from', () => {
    const glide = glideTo(map, goal);
    const from = (verdict: Verdict, reason: Reason | null = null) => {
      const said = glideCall(glide, 50, null, { verdict, reason, soft: verdict === 'unknown' });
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
  it('is dashed when something about its start or the airspace is open', () => {
    const glide = glideTo(map, goal);
    expect(glideCall(glide, 50, undefined, FINE)).toEqual({ verdict: 'ok', reason: 'air-unchecked', soft: true });
    const start = { ...FINE, reason: 'lee-unchecked', soft: true } as const;
    expect(glideCall(glide, 50, null, start)).toEqual(start);
  });
  it('warns of airspace on the way', () => {
    const line = glideTo(map, goal)!;
    const zone = zoneOn(square([x + 30, y], 8));
    expect(zoneOnWay(line, [zone])).toBe(zone);
    expect(zoneOnWay(line, [{ ...zone, floor: sea(2500) }])).toBeNull();
    expect(zoneOnWay(line, [{ ...zone, kind: 'notice' }])).toBeNull();
    /* the wing passes 1,000 to 700 m over the plain at 600 m */
    expect(zoneOnWay(line, [{ ...zone, ceiling: ground(300) }])).toBeNull();
    expect(zoneOnWay(line, [{ ...zone, ceiling: ground(1000) }])).not.toBeNull();
  });
  it('is no for a closed zone behind an open one, whatever the launch says', () => {
    const line = glideTo(map, goal)!;
    const open = zoneOn(square([x + 15, y], 4));
    const closed = zoneOn(square([x + 40, y], 4), { name: 'R', kind: 'nogo' });
    expect(zoneOnWay(line, [open, closed])).toBe(closed);
    const nobodyKnows = { verdict: 'unknown', reason: 'missing', soft: true } as const;
    expect(glideCall(line, 50, closed, nobodyKnows)).toEqual({ verdict: 'no', reason: 'airspace', soft: false });
    expect(glideCall(line, 50, open, FINE)).toEqual({ verdict: 'care', reason: 'airspace', soft: false });
  });
});
