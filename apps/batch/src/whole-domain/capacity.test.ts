import { describe, expect, it } from 'vitest';
import configuration from '../../../../packages/contracts/config/models.json' with { type: 'json' };
import { defineProduct, getProduct, mapFrameCount, PRODUCTS } from '@av/contracts/models';
import { sourceIntervalHours } from '@av/contracts';
import { sourceWindowStart } from '../source.js';
import { forecastShardGroups } from './capacity.js';

const gfs = structuredClone(configuration.models.find(model => model.modelId === 'gfs')!);
/** PR D's GFS window: hourly maps to 24 h, 3-hourly to 72 h, then a 3-hourly native tail to 168 h in groups of 4. */
const twoRate = defineProduct({ ...gfs, forecast: { ...gfs.forecast,
  window: { hourlyThrough: 24, endHour: 168, tailStepHours: 3, mapEndHour: 72, minHorizonHours: 48, framesPerShard: 1, tailFramesPerShard: 4 } } });

describe('forecastShardGroups', () => {
  it('gives every configured model its target shard count in forecast order, an even map split and bounded tail groups', () => {
    for (const product of PRODUCTS) {
      const groups = forecastShardGroups(product, product.frameHours), map = mapFrameCount(product);
      expect(groups).toHaveLength(product.execution.shards);
      expect(groups.flat()).toEqual(product.frameHours);
      const mapGroups = groups.filter(group => group[0]! <= product.mapEndHour!);
      expect(mapGroups.flat()).toHaveLength(map);
      const sizes = mapGroups.map(group => group.length);
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
      expect(groups.slice(mapGroups.length).every(group => group.length <= (product.tailFramesPerShard ?? Infinity))).toBe(true);
    }
  });

  it('shards map frames one per job and tail frames four per job', () => {
    const groups = forecastShardGroups(twoRate, twoRate.frameHours);
    expect(groups).toHaveLength(twoRate.execution.shards);
    expect(groups.slice(0, 40)).toEqual(twoRate.frameHours.slice(0, 40).map(hour => [hour]));
    expect(groups.slice(40)).toEqual([[75, 78, 81, 84], [87, 90, 93, 96], [99, 102, 105, 108], [111, 114, 117, 120],
      [123, 126, 129, 132], [135, 138, 141, 144], [147, 150, 153, 156], [159, 162, 165, 168]]);
    expect(groups.flat()).toEqual(twoRate.frameHours);
  });

  it('reads the map split from the resolved hours, so a dropped hour shrinks only its own group', () => {
    const tailDrop = forecastShardGroups(twoRate, twoRate.frameHours.filter(hour => hour !== 90));
    expect(tailDrop).toHaveLength(48);
    expect(tailDrop[41]).toEqual([87, 93, 96]);
    expect(tailDrop.filter((_, index) => index !== 41)).toEqual(forecastShardGroups(twoRate, twoRate.frameHours).filter((_, index) => index !== 41));
    const mapDrop = forecastShardGroups(twoRate, twoRate.frameHours.filter(hour => hour !== 12));
    expect(mapDrop).toHaveLength(47);
    expect(mapDrop.slice(0, 39).every(group => group.length === 1)).toBe(true);
    expect(mapDrop.slice(39)).toEqual(forecastShardGroups(twoRate, twoRate.frameHours).slice(40));
    expect(forecastShardGroups(twoRate, twoRate.frameHours.slice(40))).toEqual(forecastShardGroups(twoRate, twoRate.frameHours).slice(40));
  });

  it('splits evenly for the test-only override and refuses it with tail shards', () => {
    const single = PRODUCTS.find(product => product.tailFramesPerShard === undefined);
    expect(forecastShardGroups(single!, [1, 2, 3, 4, 5], 2)).toEqual([[1, 2, 3], [4, 5]]);
    expect(forecastShardGroups(single!, [1, 2], 8)).toEqual([[1], [2]]);
    for (const shards of [0, -1, 1.5, 257]) expect(() => forecastShardGroups(single!, [1, 2], shards)).toThrow('Invalid forecast shard count');
    expect(() => forecastShardGroups(twoRate, twoRate.frameHours, 48)).toThrow('without tail shards');
  });

  it('builds the configured GFS 168 h window hourly map shards first, with each 3 h companion inside its own shard', () => {
    const product = getProduct('gfs')!, groups = forecastShardGroups(product, product.frameHours), map = mapFrameCount(product);
    // GitHub's concurrent job cap is about 60, so GFS keeps 40 jobs: the 72 hourly map shards run in two waves ahead of
    // the 8 point-only tail shards (the matrix follows plan group order).
    expect(product.execution.parallelism).toBe(40);
    expect(map).toBe(72);
    expect(groups.slice(0, map).flat()).toEqual(product.frameHours.slice(0, map));
    expect(groups.slice(map).every(group => group[0]! > product.mapEndHour!)).toBe(true);
    for (const group of groups) for (const hour of group) {
      const interval = sourceIntervalHours(product, hour), companion = hour - interval;
      expect(interval).toBe(hour > 72 ? 3 : 1);
      if (sourceWindowStart(product.forecast, hour) !== companion && hour > 72) expect(group).toContain(companion);
    }
  });

  it('shards RRFS 84 h into 28 three-frame groups under GitHub Actions concurrency cap', () => {
    const product = getProduct('rrfs')!, groups = forecastShardGroups(product, product.frameHours);
    expect(product.execution.shards).toBe(28);
    expect(product.execution.parallelism).toBe(28);
    expect(groups).toHaveLength(28);
    expect(groups.every(group => group.length === 3)).toBe(true);
    expect(groups.flat()).toEqual(product.frameHours);
  });

  it('runs ICON New Zealand 72 shards with the same 40-job parallelism as ICON-EU', () => {
    const product = getProduct('icon')!, iconEu = getProduct('icon-eu')!;
    const groups = forecastShardGroups(product, product.frameHours);
    expect(product.execution.shards).toBe(72);
    expect(product.execution.parallelism).toBe(40);
    expect(product.execution.parallelism).toBe(iconEu.execution.parallelism);
    expect(groups).toHaveLength(72);
    expect(groups.every(group => group.length === 1)).toBe(true);
    expect(groups.flat()).toEqual(product.frameHours);
  });

  it.each([
    { end: 3, tail: 2, shards: 6, groups: [[1], [2], [3], [6, 9], [12, 15], [18]] },
    { end: 6, tail: 4, shards: 3, groups: [[1, 2], [3, 6], [9, 12, 15, 18]] },
    { end: 6, tail: 3, shards: 2, groups: [[1, 2], [3, 6]] },
    { end: 2, tail: 4, shards: 3, groups: [[1, 2], [3, 6, 9, 12], [15, 18]] }
  ])('partitions partial and full tails after hour $end', ({ end, tail, shards, groups }) => {
    const frameHours = groups.flat();
    const configured = { frameHours, mapEndHour: end, tailFramesPerShard: tail, execution: { ...twoRate.execution, shards } };
    expect(forecastShardGroups(configured, frameHours)).toEqual(groups);
  });

  it('refuses a tail that leaves the map no shard', () => {
    expect(() => forecastShardGroups({ ...twoRate, execution: { ...twoRate.execution, shards: 8 } }, twoRate.frameHours)).toThrow('Invalid forecast shard count');
  });
});
