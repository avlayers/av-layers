import { describe, expect, it } from 'vitest';
import { blowing, eastOf, GOAL, mapFrom, PLAIN, X as x, Y as y } from '../../test/plain.ts';
import { KREUZJOCH } from '../../test/zones.ts';
import { distance, metresPerUnit, type Pos } from '../geo.ts';
import { kmh } from '../limits.ts';
import type { Relief } from '../relief.ts';
import { arrivalVerdict, flownSteps, glidingAt, heightCheck, isLow, type Glide } from './glide.ts';
import {
  bestGlide,
  flyAlong,
  glideMap,
  glideTo,
  isInRange,
  isPastGround,
  reachesPast,
  searchRadius,
  type GlideMap
} from './map.ts';
import { isReached } from './search.ts';
import type { AreaWind } from './wind.ts';

const map = mapFrom(1600);
/** The verdict by the heights, for a goal 50 m above the ground. */
const said = (glide: Glide | null): string => {
  const { verdict, reason } = heightCheck(glide, 50);
  return [verdict, reason ?? ''].join(' ').trim();
};
/** The same path in another wind. */
const again = (own: GlideMap, { path, isFound }: Glide, wind: AreaWind | null): Glide =>
  flyAlong({ ...own, wind }, path, isFound);

describe('a glide over real distances', () => {
  it('arrives with the height that the wing has left', () => {
    const glide = glideTo(map, GOAL)!;
    const metres = distance(KREUZJOCH, GOAL);
    expect(glide.ok).toBe(true);
    expect(glide.arrivalHeight).toBeCloseTo(1000 - metres / 8, -2);
    expect(arrivalVerdict(glide, 50)).toBe('ok');
  });
  it('does not reach the goal against a strong wind', () => {
    const { ok, arrivalHeight } = again(map, glideTo(map, GOAL)!, blowing(-9.8));
    expect(ok && arrivalHeight >= 50).toBe(false);
    expect(said(glideTo(map, eastOf(400)))).toBe('no too-low');
  });
});

it('ends at its goal in every direction, also with larger cells and in other wind', () => {
  const round = [-1, 0, 1].flatMap(east => [-1, 0, 1].map(south => [east, south] as const)).filter(([a, b]) => a || b);
  for (const [alt, far] of [
    [1600, 55],
    [3000, 160]
  ] as const) {
    const own = mapFrom(alt);
    for (const [east, south] of round) {
      const to: Pos = [x + east * far, y + south * far];
      const glide = glideTo(own, to)!;
      const height = alt - 600 - distance(KREUZJOCH, to) / 8;
      expect(Math.abs(glide.arrivalHeight - height), `${east},${south} from ${alt} m`).toBeLessThan(25);
      for (const { path, steps, arrivalHeight } of [glide, again(own, glide, blowing(0.1))]) {
        expect(distance(path[0]!, KREUZJOCH) + distance(path.at(-1)!, to)).toBeLessThan(1);
        expect(distance(steps.at(-1)!.at, to)).toBeLessThan(1);
        expect(Math.abs(arrivalHeight - height)).toBeLessThan(40);
      }
    }
  }
});
it('is drawn up to the ground that it meets', () => {
  const far = glideTo(map, eastOf(160))!;
  const drawn = (grazes: number) => flownSteps(far, grazes).at(-1)!;
  const { z, ground: below, metres } = drawn(0);
  expect([far.contact !== null, z - below > 0, z - below < 25]).toEqual([true, true, true]);
  expect(drawn(30).metres).toBeGreaterThan(metres);
  expect(drawn(500).metres).toBe(far.contact!.metres);
});

it('has the wing at any distance from the start', () => {
  const glide = glideTo(map, GOAL)!;
  const { metres, steps } = glide;
  const half = glidingAt(glide, metres / 2);
  expect(half.metres).toBeCloseTo(metres / 2, 6);
  expect(half.z).toBeCloseTo((glidingAt(glide, 0).z + glidingAt(glide, metres).z) / 2, -1);
  expect(distance(KREUZJOCH, half.at)).toBeCloseTo(metres / 2, -1);
  expect([glidingAt(glide, -5).z, glidingAt(glide, metres * 2).z]).toEqual([steps[0]!.z, steps.at(-1)!.z]);
});
it('has no path to its own start', () => {
  expect([glideTo(map, KREUZJOCH), glideTo(map, eastOf(0.05))]).toEqual([null, null]);
  expect(glideTo(map, eastOf(1))!.steps.length).toBeGreaterThan(1);
});

it('has the same range over land below sea level', () => {
  /* the Dead Sea is at −430 m */
  const over = (level: number) => {
    const own = mapFrom(level + 350, { at: () => level });
    const { ok, arrivalHeight } = glideTo(own, eastOf(15))!;
    return [own.reach.height.filter(isReached).length, ok, Math.round(arrivalHeight)];
  };
  expect(over(-430)).toEqual(over(600));
  expect(over(-430)[1]).toBe(true);
});

describe('the grid of a glide', () => {
  const from = (alt: number, relief: Relief = PLAIN, isRough = false) =>
    mapFrom(alt, relief, { goalHeight: 0, isRough });
  it('has larger cells from high up and for a rough search', () => {
    const cells = (alt: number, isRough = false) => from(alt, PLAIN, isRough).cell;
    expect([cells(1600), cells(3000), cells(5000)]).toEqual([2, 4, 8]);
    expect([cells(1600, true), cells(3000, true)]).toEqual([4, 8]);
    expect(glideTo(from(3000), eastOf(250))!.ok).toBe(true);
    expect(glideTo(from(1600), eastOf(250))).toBeNull();
  });
  it('has the path of the smaller cells also from high up', () => {
    /* a gap 300 m wide in a wall, which cells of 300 m do not show */
    const gap: Relief = { at: (at, up) => (Math.abs(at - x - 40) < 2 && Math.abs(up - y - 0.5) > 2 ? 3400 : 600) };
    const [low, high] = [2200, 3000].map(alt => mapFrom(alt, gap));
    expect([low!.cell, high!.cell]).toEqual([2, 4]);
    expect([low!, high!].map(own => glideTo(own, eastOf(70))!.ok)).toEqual([true, true]);
  });
  it('treats unknown ground as a wall', () => {
    const known: Relief = { at: at => (at < x + 50 ? 600 : null) };
    const own = from(1600, known);
    expect([40, 60].map(units => glideTo(own, eastOf(units))!.ok)).toEqual([true, false]);
    /* the search stops at it, and so does a glide along a line */
    const { reach, side, cell } = own;
    const beyond = Array.from(reach.height).filter((_, k) => ((k % (2 * side + 1)) - side) * cell >= 50);
    expect([beyond.length > 0, beyond.some(isReached)]).toEqual([true, false]);
    expect(glideTo(own, eastOf(60))!.contact).not.toBeNull();
    expect(glideMap({ ...map, relief: { at: () => null } })).toBeNull();
  });
  it('tells a range that ends at the edge of the known ground from one that ends short of it', () => {
    const within = (units: number): Relief => ({
      at: (at, up) => (Math.max(Math.abs(at - x), Math.abs(up - y)) < units ? 600 : null)
    });
    const edge = (units: number): number => units * metresPerUnit(y);
    expect(reachesPast(from(1600, within(50)), edge(50))).toBe(true);
    expect(reachesPast(from(1600, within(150)), edge(150))).toBe(false);
    expect(searchRadius([x, y]) / 1000).toBeCloseTo(51, 0);
  });
  it('tells a goal past the ground of its largest search from one out of reach', () => {
    const within = (units: number): Relief => ({ at: at => (Math.abs(at - x) < units ? 600 : null) });
    const high = from(9000, within(689));
    expect([high.cell, high.side * high.cell]).toEqual([8, 688]);
    /* past the grid, also over known ground and where an unknown goal rounds to its edge cell; inside it, not */
    expect([720, 690, 600].map(units => isPastGround(high, eastOf(units)))).toEqual([true, true, false]);
    expect([700, 690].map(units => isPastGround(from(9000), eastOf(units)))).toEqual([true, false]);
    /* the inner half of the edge cell is inside the grid */
    const inner: Relief = { at: at => (Math.abs(at - x - 686) < 1 || Math.abs(at - x) >= 689 ? null : 600) };
    expect(isPastGround(from(9000, inner), eastOf(686))).toBe(false);
    /* a range that ends inside its grid, and a hole in the ground inside it, keep a wall */
    const holed: Relief = { at: at => (Math.abs(at - x - 300) < 5 || Math.abs(at - x) >= 689 ? null : 600) };
    expect([isPastGround(from(1600, within(50)), eastOf(60)), isPastGround(from(9000, holed), eastOf(300))]).toEqual([
      false,
      false
    ]);
  });
  it('includes ridges narrower than a cell', () => {
    const narrow: Relief = { at: at => (at > x + 30.4 && at < x + 31.6 ? 3000 : 600) };
    const { reach, side } = from(1600, narrow);
    const inReach = (cells: number): boolean => reach.height[side * (2 * side + 1) + side + cells]! > 0;
    expect([14, 17].map(inReach)).toEqual([true, false]);
  });
  it('needs more height over a ridge on a straight line than on a path of the search', () => {
    /* 30 m above a ridge at 2 km: half of the clearance of the search */
    const relief: Relief = { at: at => (Math.abs(at - x - 30) < 1 ? 1290 : 600) };
    const [path, line] = [true, false].map(isFound => flyAlong({ ...map, relief }, [KREUZJOCH, GOAL], isFound));
    expect([path!.lowest!.height > 25, path!.lowest!.height < 50]).toEqual([true, true]);
    expect([path!.ok, line!.ok]).toEqual([true, false]);
  });
  it('reports the lowest point and the point of contact', () => {
    /* a hill at 30 units, 2.2 km: the wing is still 1,320 m high there */
    const hill = (top: number): Relief => ({ at: (at, up) => (Math.hypot(at - x - 30, up - y) < 3 ? top : 600) });
    const east = (at: Pos | undefined): number => Math.round((at?.[0] ?? 0) - x);
    const over = glideTo(from(1600, hill(900)), GOAL)!;
    expect([over.ok, east(over.lowest?.at), over.lowest!.at[1]]).toEqual([true, 32, y]);
    const wall: Relief = { at: at => (Math.abs(at - x - 30) < 3 ? 1400 : 600) };
    const into = glideTo({ ...map, relief: wall }, GOAL)!;
    expect([into.ok, east(into.contact?.at)]).toEqual([false, 27]);
  });
  it('is stopped by everything before the goal, also shortly before it', () => {
    /* a wall 200 m before the goal: the wing is 474 m above the ground there */
    const wall = (top: number): Relief => ({ at: at => (Math.abs(at - GOAL[0] + 3) < 1 ? 600 + top : 600) });
    const over = (top: number) => glideTo({ ...map, relief: wall(top) }, GOAL)!;
    expect([480, 470].map(top => over(top).contact !== null)).toEqual([true, false]);
    expect([480, 470, 440, 420].map(top => said(over(top)))).toEqual(['no terrain', 'no terrain', 'care just', 'ok']);
    expect(over(440).lowest!.height).toBeCloseTo(34, 0);
  });
  it('can be flown again along the same path', () => {
    const wall: Relief = { at: (at, up) => (Math.abs(at - x - 20) < 4 && up > y - 12 ? 2500 : 600) };
    const own = from(1600, wall);
    const round = glideTo(own, eastOf(40))!;
    expect([round.ok, round.path.length > 2]).toEqual([true, true]);
    expect(again(own, round, null).arrivalHeight).toBeCloseTo(round.arrivalHeight, 6);
  });
});

describe('leaving a launch', () => {
  /** Metres east of the launch. */
  const metresTo = (at: number): number => (at - x) * metresPerUnit(y);
  const from = (height: (metresEast: number) => number, to: number) => {
    const relief: Relief = { at: at => height(metresTo(at)) };
    return glideTo(mapFrom(height(0) + 10, relief, { goalHeight: 0 }), eastOf(to / metresPerUnit(y)))!;
  };
  /* a slope to both sides of a ridge that is 40 m above the launch, 200 m to the west */
  const ridge = (metres: number): number => 1640 - Math.abs(metres + 200) * 0.2;
  it('tolerates a position slightly behind the edge', () => {
    const edge = (metres: number): number => (metres < 250 ? 1600 : 1600 - (metres - 250) * 0.4);
    expect(from(edge, 2500).ok).toBe(true);
  });
  it('is a care if the wing stays close to the ground after it', () => {
    /* the slope falls by 1 m on 5 m, then on 3 m: 420 m from the launch the wing is 41 m above it */
    const gentle = (metres: number): number => 1600 - Math.min(metres, 700) / 5 - Math.max(0, metres - 700) / 3;
    const [flat, steep] = [from(gentle, 2500), from(metres => 1600 - metres / 3, 2500)];
    expect([flat!, steep!].map(said)).toEqual(['care just', 'ok']);
    expect(flat!.lowest!.height).toBeCloseTo(41, -1);
  });
  it('is not possible through the hill behind it', () => {
    expect(from(ridge, 2500).ok).toBe(true);
    expect(from(ridge, -2500).ok).toBe(false);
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
    glideTo(mapFrom(1600, crest(end, top ?? 1415, cells)), GOAL)!;
  it('is flown around with a second search', () => {
    const glide = over(16);
    expect([glide.ok, glide.path.length > 2]).toEqual([true, true]);
    expect(said(glide)).toBe('ok');
    /* also if its cells are 115 m below its crest */
    expect(over(16, 1415, 1300).ok).toBe(true);
  });
  it('is a reason of its own without a way around', () => {
    const glide = over(1000);
    expect([glide.ok, glide.isFound, glide.arrivalHeight > 300]).toEqual([false, true, true]);
    expect(said(glide)).toBe('no terrain');
  });
  it('is a care if the wing passes it below the least height', () => {
    const glide = over(1000, 1355);
    expect(glide.lowest!.height).toBeCloseTo(35, -1);
    expect([isLow(glide), said(glide)]).toEqual([true, 'care just']);
    /* the way around has enough height */
    expect(said(over(16, 1355))).toBe('ok');
  });
});

describe('the best glide in a wind', () => {
  /** The glide, and the number of searches in the wind. */
  function best(calm: GlideMap, goal: Pos, wind: AreaWind | null) {
    let searches = 0;
    const glide = bestGlide(calm, goal, wind, () => {
      searches++;
      return glideMap({ ...calm, wind });
    });
    return { glide, searches };
  }
  it('has the path of still air while that keeps its height', () => {
    const { glide, searches } = best(map, GOAL, blowing(-1));
    expect([said(glide), searches]).toEqual(['ok', 0]);
    expect(glide!.path).toEqual(glideTo(map, GOAL)!.path);
    expect(glide!.arrivalHeight).toBeLessThan(glideTo(map, GOAL)!.arrivalHeight - 30);
    expect(best(map, GOAL, null)).toEqual({ glide: glideTo(map, GOAL), searches: 0 });
  });
  it('cannot cross even a short stretch without forward progress', () => {
    const wing = { ...map.wing, speed: kmh(20) };
    const high = mapFrom(2400, { at: () => 1200 }, { wing });
    const goal = eastOf(400 / metresPerUnit(y));
    for (const wind of [blowing(-kmh(21)), blowing(0, kmh(21))]) {
      const { glide, searches } = best(high, goal, wind);
      expect([searches, said(glide), glide!.ok, isInRange(high, goal, wind)]).toEqual([
        1,
        'no slow-ground',
        false,
        false
      ]);
      expect(glidingAt(glide!, 400)).toMatchObject({ metres: 0, speed: 0 });
      expect(flownSteps(glide!, 0)).toHaveLength(1);
      expect(glide!.steps.every(step => Number.isFinite(step.z))).toBe(true);
    }
    expect(said(best(high, goal, blowing(-kmh(12))).glide)).toBe('ok');
  });
  it('uses a flyable detour around a patch of wind stronger than the wing', () => {
    const wind: AreaWind = {
      at(at, up) {
        if (Math.abs(at - x - 30) < 15 && Math.abs(up - y) < 6) return [-12, 0];
        return Math.abs(up - y) < 12 ? [-3, 0] : [0, 0];
      }
    };
    const high = mapFrom(1650);
    const direct = again(high, glideTo(high, GOAL)!, wind);
    expect(said(direct)).toBe('no slow-ground');
    const { glide } = best(high, GOAL, wind);
    expect(said(glide)).toBe('ok');
    expect(glide!.path.length).toBeGreaterThan(2);
  });
  it('goes around a headwind that is only in the valley between them', () => {
    const valley: AreaWind = { at: (_x, up) => (Math.abs(up - y) < 10 ? [-6, 0] : [0, 0]) };
    expect([isInRange(map, GOAL, valley), said(best(map, GOAL, valley).glide)]).toEqual([false, 'ok']);
    expect([isInRange(map, GOAL, blowing(-1)), isInRange(map, eastOf(130), blowing(-2))]).toEqual([true, false]);
  });
  it('has a path of its own where the wind leads to another way', () => {
    /* two gaps in a wall between the start and the goal: in a wind from the south the way through the southern one is too low */
    const gaps: Relief = {
      at(at, up) {
        const [east, north] = [at - x, y - up];
        if (Math.abs(east - 30) > 3) return 600;
        return Math.abs(north - 16) < 4 || Math.abs(north + 9) < 4 ? 1230 : 2500;
      }
    };
    const own = mapFrom(1600, gaps);
    const wind = blowing(0, 4);
    const before = glideTo(own, GOAL)!;
    const { glide, searches } = best(own, GOAL, wind);
    expect([before, again(own, before, wind), glide].map(said)).toEqual(['ok', 'no terrain', 'ok']);
    const northmost = ({ path }: Glide): number => Math.max(...path.map(([, up]) => y - up));
    expect([northmost(before) < 1, northmost(glide!) > 11, searches]).toEqual([true, true, 1]);
  });
  it('is found for a goal that only the wind brings in reach', () => {
    const { glide, searches } = best(map, eastOf(180), blowing(9));
    expect([glide!.ok, glide!.arrivalHeight > 50, searches]).toEqual([true, true, 1]);
  });
  it('is not worse than the path of still air', () => {
    /* above 1,500 m the wind is stronger than the wing */
    const wind: AreaWind = { at: (_x, _y, z) => (z > 1500 ? [2, 13] : [0, 0]) };
    const { glide } = best(map, GOAL, wind);
    const [before, own] = [again(map, glideTo(map, GOAL)!, wind), glideTo(glideMap({ ...map, wind })!, GOAL)!];
    expect(glide!.arrivalHeight).toBe(Math.max(before.arrivalHeight, own.arrivalHeight));
  });
});
