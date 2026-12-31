/** Weather that the sample week does not have, one kind for each hour: what the map says about a launch, compared with its page and with v1. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { assessHour } from '@av/client';
import type { Hour } from '@av/air';
import { blow, GROUND, judge, noon, say } from '../packages/pilot/test/noon.ts';
import { openAlps, type Alps } from './fixtures/alps-feed.js';
import type { Cell } from './fixtures/alps.js';

/** Temperature above a ground with 24 °C, in air that thermals mix up to 1,600 m. */
const MIXED = 1600;
const tempAt = (up: number): number => 24 - 0.01 * Math.min(up, MIXED) - 0.004 * Math.max(0, up - MIXED);
/** The calm noon of the tests of `@av/pilot`, moved to another ground, with thermals. Heights of clouds are above the sea. */
function over(ground: number, { wet = [], ...change }: Parameters<typeof noon>[0] = {}): Hour {
  const up = ground - GROUND;
  const hour = noon({ wet: wet.map(([lo, hi]) => [lo - up, hi - up]), ...change });
  const levels = hour.levels.map(level => {
    const temp = tempAt(level.z - GROUND);
    return { ...level, z: level.z + up, temp, dew: temp - (level.temp! - level.dew!) };
  });
  return { ...hour, ground, levels, lift: { ...hour.lift, top: ground + MIXED } };
}
/** A layer at the height of many launches. */
const cloudy = (low: number) => ({ wet: [[1650, 2300]], cover: { all: low, low, mid: 0, high: 0 } }) as const;
/** Humid enough for cumulus above that layer. */
const HUMID = { dew: 12 };
/** Gusts of 54 km/h in every other cell, m/s. Between the cells they are weaker. */
const squalls = ({ column, row }: Cell): number => ((column + row) % 2 ? 5 : 15);
/** A plateau above most launches, as in a coarse model. The wind from the south-west is strong from 400 m above it on. */
const PLATEAU = 2300;
function overPlateau(): Hour {
  const hour = over(PLATEAU, { from: 225, speed: 8 });
  const strong = blow(225, 28);
  return { ...hour, levels: hour.levels.map(level => (level.z < PLATEAU + 400 ? level : { ...level, ...strong })) };
}
interface Weather {
  readonly hour: (ground: number, cell: Cell) => Hour;
  /** A reason that some page has. */
  readonly reason: string | null;
}
const WEATHER: Readonly<Record<number, Weather>> = {
  9: { hour: ground => over(ground), reason: null },
  10: { hour: ground => over(ground, cloudy(0.45)), reason: 'in-cloud' },
  11: { hour: ground => over(ground, { ...cloudy(0.9), ...HUMID }), reason: 'in-cloud' },
  12: { hour: (ground, cell) => over(ground, { gust: squalls(cell) }), reason: 'gust-far' },
  13: { hour: overPlateau, reason: 'lee' }
};
/** At 11:00 the forecast has only the total cover, like the Canadian model. */
const TOTAL_ONLY = 24 + 11;

let alps: Alps;
beforeAll(async () => {
  alps = await openAlps({
    // Only tomorrow's weather is read. Include the hours around it for the storm check and clock changes.
    frameHours: Array.from({ length: 17 }, (_, i) => 29 + i),
    hour: (hour, cell) => WEATHER[cell.t - 24]?.hour(hour.ground, cell) ?? hour,
    isMissing: (field, { t }) => t === TOTAL_ONLY && /^cloud(Low|Mid|High)/.test(field)
  });
}, 180_000);
afterAll(() => alps?.close());

/** The marks of many launches are from the launch file, or without one from the tiles of the map. */
const SOURCES = ['files', 'tiles'] as const;
const CASES = SOURCES.flatMap(from => Object.entries(WEATHER).map(([hour, { reason }]) => ({ from, hour, reason })));
it.each(CASES)(
  'the map knows from the $from what the page of a launch knows, $hour:00',
  async ({ from, hour, reason }) => {
    const at = alps.tomorrow(Number(hour));
    const spots = await alps.launches();
    const marks = await alps.marksOf(spots, at, from);
    const reasons = new Set<string | null>();
    const wrong: string[] = [];
    for (const [i, spot] of spots.entries()) {
      const own = (await alps.weekAt(spot)).at(at)!;
      const { verdict, reason: why } = judge(own, { at: spot });
      const [page, map] = [say(own, { at: spot }), say(marks[i]!, { at: spot })];
      reasons.add(why);
      /* a cloud can be left open on the map, which does not know its height */
      const isMissed = verdict === 'no' && why !== 'in-cloud' ? /^ok/.test(map) : page !== 'ok' && map === 'ok';
      if (isMissed) wrong.push(`${spot.name}: ${page}, map ${map}`);
    }
    expect(wrong).toEqual([]);
    expect([...reasons]).toContain(reason);
  }
);
it('a hazard of v1 is never in limits, on the page or on the map', async () => {
  const at = alps.tomorrow(12);
  const spots = await alps.launches();
  const marks = await Promise.all(SOURCES.map(from => alps.marksOf(spots, at, from)));
  let hazards = 0;
  for (const [i, spot] of spots.entries()) {
    const frame = (await alps.framesAt(spot)).find(({ validTime }) => Date.parse(validTime) === at)!;
    if (assessHour(frame, alps.build).status !== 'hazard') continue;
    hazards++;
    for (const own of [(await alps.weekAt(spot)).at(at)!, ...marks.map(all => all[i]!)])
      expect(judge(own, { at: spot }).verdict, spot.name).toBe('no');
  }
  expect(hazards).toBeGreaterThan(0);
});
it('a storm check that ends at the edge of the grid leaves the call open', async () => {
  const at = alps.tomorrow(9);
  const stormAt = async (lon: number) => (await alps.weekAt({ lat: 47.4, lon })).at(at)!.risks!.storm;
  expect([await stormAt(11.4), await stormAt(10.9)]).toEqual([0, null]);
});
