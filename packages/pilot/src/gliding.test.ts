import { describe, expect, it } from 'vitest';
import { ground, KREUZJOCH, sea, square, zoneOn } from '../test/zones.ts';
import { NO_CALL, type Reason, type Verdict } from './call/index.ts';
import { distance, metresPerUnit, type Pos } from './geo.ts';
import { glideAgain, glideCall, glideMap, glideTo, margin, zoneOnWay } from './gliding.ts';
import { WINGS } from './limits.ts';
import type { Relief } from './relief.ts';

const [x, y] = KREUZJOCH;
const plain: Relief = { at: () => 600 };
const map = glideMap(plain, KREUZJOCH, 1600, WINGS.std, () => [0, 0], 50)!;
const goal: Pos = [x + 60, y];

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
    expect(glideCall(far, 50, null, null)).toMatchObject({ verdict: 'no', reason: 'too-low' });
  });
});

it('has no line to where it starts', () => {
  expect([glideTo(map, KREUZJOCH), glideTo(map, [x + 0.05, y])]).toEqual([null, null]);
  expect(glideTo(map, [x + 1, y])!.steps.length).toBeGreaterThan(1);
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
  it('never says more than the launch it starts from', () => {
    const glide = glideTo(map, goal);
    const from = (verdict: Verdict, reason: Reason | null = null) => {
      const said = glideCall(glide, 50, null, { ...NO_CALL, verdict, reason });
      return [said.verdict, said.reason];
    };
    expect(glideCall(glide, 50, null, null).verdict).toBe('ok');
    expect([from('ok'), from('care', 'gust'), from('unknown'), from('no', 'storm')]).toEqual([
      ['ok', null],
      ['care', 'gust'],
      ['unknown', null],
      ['no', 'storm']
    ]);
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
    const nobodyKnows = { ...NO_CALL, verdict: 'unknown' } as const;
    expect(glideCall(line, 50, closed, nobodyKnows)).toEqual({ verdict: 'no', reason: 'airspace' });
    expect(glideCall(line, 50, open, null)).toEqual({ verdict: 'care', reason: 'airspace' });
  });
});
