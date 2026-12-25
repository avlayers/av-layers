import { expect, it } from 'vitest';
import { valueOf } from '@av/feed';
import { call, facts, PILOTS, type Box, type Verdict } from '@av/pilot';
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
    for (let t = 0; t < 7 * 24; t++) {
      const hour = week.at(ms(t));
      if (!hour) continue;
      const { verdict, reason } = call(facts(hour, spot), spot, PILOTS.local);
      count[verdict]++;
      if (verdict !== 'ok') expect(reason, `${spot.name} at ${t}`).toBeTruthy();
    }
  }
  expect(Math.min(count.ok, count.care, count.no), JSON.stringify(count)).toBeGreaterThan(100);
});
