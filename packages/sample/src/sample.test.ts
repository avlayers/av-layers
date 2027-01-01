import { expect, it } from 'vitest';
import { RIDGE, unserved, valueOf } from '@av/feed';
import { call, DEFAULT_LIMITS, facts, kmh, type Box, type Verdict } from '@av/pilot';
import { madeAnew, promisesUnservedAreas, questionsTo } from '../../feed/test/same.ts';
import { sampleAssets } from './assets.ts';
import { createSampleFeed } from './feed/index.ts';
import { ORIGIN } from './ground.ts';

const feed = createSampleFeed({ assets: sampleAssets() });
const EVERYWHERE: Box = [ORIGIN[0], ORIGIN[1], ORIGIN[0] + 1024, ORIGIN[1] + 1516];
const launches = valueOf(feed.launches(EVERYWHERE))!;

it('has every launch of the region on real terrain', () => {
  expect(launches).toHaveLength(44);
  for (const spot of launches) expect(spot.alt, spot.name).toBeGreaterThan(400);
});

it('has the same object as its answer until the data change', () => {
  const [spot] = launches;
  const ms = feed.clock(spot!).ms(13);
  for (const gaps of [false, true]) {
    feed.set({ gaps });
    expect(madeAnew(questionsTo(feed, { place: { lat: 47.1, lon: 11.3 }, spot: spot!, ms })), `${gaps}`).toEqual([]);
  }
  feed.set({ gaps: false });
});

it('saves areas only without gaps, as the live feed does not yet', () => {
  for (const gaps of [false, true]) {
    feed.set({ gaps });
    expect(feed.savesAreas, `${gaps}`).toBe(!gaps);
    expect(promisesUnservedAreas(feed), `${gaps}`).toBe(false);
  }
  feed.set({ gaps: false });
});

it('has the same GFS whether the app or the pilot chooses it', () => {
  const { ms } = feed.clock(launches[0]!);
  const [auto, gfs] = [null, 'gfs'].map(model => valueOf(feed.week(launches[0]!, { model }))!);
  for (let t = 0; t < 7 * 24; t += 3) {
    const isSame = auto!.run(ms(t))?.model === 'gfs';
    if (isSame) expect(auto!.at(ms(t)), `hour ${t}`).toEqual(gfs!.at(ms(t)));
  }
  expect(auto!.at(ms(12))).not.toEqual(gfs!.at(ms(12)));
});

it('has hours of every kind, with a reason for each one that is not in limits', () => {
  const count: Record<Verdict, number> = { ok: 0, care: 0, no: 0, unknown: 0 };
  for (const spot of launches) {
    const week = valueOf(feed.week(spot, { model: null }))!;
    const { ms } = feed.clock(spot);
    for (let t = 6; t < 7 * 24; t += 5) {
      const hour = week.at(ms(t));
      if (!hour) continue;
      const { verdict, reason } = call(facts(hour, spot), spot, DEFAULT_LIMITS);
      count[verdict]++;
      if (verdict !== 'ok') expect(reason, `${spot.name} at ${t}`).toBeTruthy();
    }
  }
  expect(Math.min(count.ok, count.care, count.no), JSON.stringify(count)).toBeGreaterThan(20);
});

it('has the same wind over an area as at each of its places', () => {
  const spot = launches[0]!;
  const ms = feed.clock(spot).ms(13);
  const [x, y] = spot.at;
  const area = valueOf(feed.winds(ms, [x - 50, y - 50, x + 50, y + 50], { model: null }))!;
  const { levels, ground } = valueOf(feed.week(spot, { model: null }))!.at(ms)!;
  for (const { z, u, v } of levels.filter(level => level.z > ground + 300 && level.z < 4000)) {
    const [east, north] = area.at(x, y, z)!;
    /* the wind of an area is read at places about 1 km apart */
    expect(Math.hypot(east - u!, north - v!), `${z} m`).toBeLessThan(1.5);
  }
});
it('has the wind at the surface at the top of the lift where there is no lift', () => {
  const { ms } = feed.clock(launches[0]!);
  const isAtSurface = (t: number): readonly boolean[] => {
    const [top, surface] = (['top', 'surface'] as const).map(kind =>
      valueOf(feed.wind({ kind }, ms(t), EVERYWHERE, { model: null }, 0))!
    );
    return launches.map(({ at, name }) => {
      const isLow = top!.isAtSurface!(...at);
      expect(top!.at(...at)?.join() === surface!.at(...at)?.join(), `${name} at ${t}`).toBe(isLow);
      return isLow;
    });
  };
  expect([5, 13].map(t => new Set(isAtSurface(t)))).toEqual([new Set([true]), new Set([false])]);
});
it('has no top and no climb where there is no lift', () => {
  const [spot] = launches;
  const { ms } = feed.clock(spot!);
  const week = valueOf(feed.week(spot!, { model: null }))!;
  expect(week.at(ms(5))!.lift).toMatchObject({ top: null, climb: 0 });
  expect(week.at(ms(13))!.lift.top).toBeGreaterThan(spot!.alt);
});
it('has less lift at a ridge than the wind that causes it', () => {
  const { ms } = feed.clock(launches[0]!);
  let strongest = 0;
  let suppressed = 0;
  for (let t = 9; t < 7 * 24; t += 3) {
    const lift = valueOf(feed.field('ridge', ms(t), EVERYWHERE, { model: null }, 0))!;
    const wind = valueOf(feed.winds(ms(t), EVERYWHERE, { model: null }))!;
    const ridgeWind = valueOf(feed.wind({ kind: 'ground', metres: 50 }, ms(t), EVERYWHERE, { model: null }, 0))!;
    const gust = valueOf(feed.field('gust', ms(t), EVERYWHERE, { model: null }, 0))!;
    for (const { at, alt, name } of launches) {
      const value = lift.at(...at)!;
      if (Math.hypot(...ridgeWind.at(...at)!) >= kmh(36) || gust.at(...at)! >= kmh(44)) {
        expect(value, `${name} at ${t}`).toBe(0);
        suppressed++;
      }
      strongest = Math.max(strongest, value);
      /* a slope of 45 degrees turns the whole wind upwards */
      expect(value, `${name} at ${t}`).toBeLessThanOrEqual(Math.hypot(...wind.at(...at, alt + RIDGE.above)!) + 0.5);
    }
  }
  expect(suppressed).toBeGreaterThan(0);
  expect(strongest).toBeGreaterThan(1);
});
it('takes the visibility from GFS where the finest model has none', () => {
  const { ms } = feed.clock(launches[0]!);
  const gaps = createSampleFeed({ assets: sampleAssets(), gaps: true });
  const [own, other] = [feed, gaps].map(from => valueOf(from.field('sight', ms(13), EVERYWHERE, { model: null }, 0))!);
  expect([own!.from.name, other!.from.name]).toEqual(['ICON-EU', 'GFS']);
  const [x, y] = launches[0]!.at;
  expect(other!.at(x, y)).toBeGreaterThan(1000);
  expect(gaps.field('sight', ms(13), EVERYWHERE, { model: 'icon-eu' }, 0)).toEqual(unserved('layer'));
});
