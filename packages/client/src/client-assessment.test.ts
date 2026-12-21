import { expect, it } from 'vitest';
import { STAR_CHECK_GUSTS, STAR_CHECK_LOW_CLOUD, STAR_CHECK_WIND_ALOFT, STAR_CHECK_WIND_LOW, STAR_FLAG_STORM, STAR_FLAG_UNSTABLE, STAR_FLAG_WET } from '@av/soaring';
import { fixtureBuild } from '~tests/forecast-fixture';
import { starHour } from '~tests/hour-fixture';
import type { PinnedBuild } from './client-types';
import { assessHour, boltLevel, checkedHour, hourStars } from './client-assessment';
import { stormWord } from './client-view';

const build = fixtureBuild({ layers: ['usable-lift-msl', 'star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'storm-level'] });
/** The same build as a star method v8 writer publishes it. */
const withStarMethod = (methodId: string): PinnedBuild => ({ ...build, manifest: { ...build.manifest, descriptors: { ...build.manifest.descriptors, layers: { ...build.manifest.descriptors.layers,
  'star-rating': { ...build.manifest.descriptors.layers['star-rating'], methodId } } } } });
const v13 = withStarMethod('native-star-rating-v13'), v12 = withStarMethod('native-star-rating-v12'), v8 = withStarMethod('native-star-rating-v8'), v7 = withStarMethod('native-star-rating-v7');
const ids = (hour: ReturnType<typeof assessHour>) => hour.hazards.map(hazard => hazard.id);

it('unions sampled gusts and rain across retained methods and keeps the original reason', () => {
  for (const source of [v7, v8, v13]) {
    for (const [gust, rain] of [[6 * 0.55 + 20 * 0.45, 3 * 0.45], [44 / 3.6, 1]] as const) {
      const frame = starHour(5, 'climb', 0, { 'wind-gust-10m': gust, 'precip-rate': rain });
      expect(hourStars(frame, source)).toEqual({ status: 'hazard', stars: null });
      expect(assessHour(frame, source)).toMatchObject({
        status: 'hazard', stars: null, factor: 'climb', limit: 'gusts', hazards: [{ id: 'gusts' }, { id: 'rain' }]
      });
    }
    const below = starHour(5, 'climb', 0, { 'wind-gust-10m': 43.9 / 3.6, 'precip-rate': 0.99 });
    expect(assessHour(below, source)).toMatchObject({ status: 'valid', stars: 5, limit: null, hazards: [] });
    const storm = starHour('hazard', 'gusts', 0, { 'wind-gust-10m': 15, 'precip-rate': 1, 'storm-level': 2 });
    expect(ids(assessHour(storm, source))).toEqual(['storm', 'gusts', 'rain']);
  }
});

it('reads the star cell, its limit and the hazards, storm first', () => {
  const rated = assessHour(starHour(3.55, 'climb', STAR_FLAG_UNSTABLE | STAR_FLAG_WET), v7);
  expect(rated).toMatchObject({ status: 'valid', stars: 3.5, factor: 'climb', limit: 'climb', hazards: [], advisories: ['unstable', 'wet'], missing: [], windChecks: 'unknown',
    gust: { state: 'unread' }, rain: { state: 'unread' }, cape: { state: 'unread' }, stormLevel: { kind: 'absent' } });
  // Nothing limits 5 stars, but the factor stays for the views that decide on it.
  expect(assessHour(starHour(5, 'climb'), v7)).toMatchObject({ factor: 'climb', limit: null, missing: [] });
  expect(assessHour(starHour(5, 'hazard-data-missing'), v7)).toMatchObject({ stars: 5, factor: 'hazard-data-missing', limit: null, hazards: [] });
  expect(assessHour(starHour(2, 'storms'), v7).advisories).toEqual(['storm-risk']);
  // A hazard's factor follows the storm: the ring, then the bolt's level.
  expect(assessHour(starHour('hazard', 'gusts', STAR_FLAG_STORM, { 'storm-level': 3 }), v7).hazards)
    .toEqual([{ id: 'storm', level: 3 }, { id: 'storm-ring' }, { id: 'gusts' }]);
  expect(assessHour(starHour('hazard', 'storm', STAR_FLAG_STORM, { 'storm-level': 0 }), v7).hazards).toEqual([{ id: 'storm', level: null }]);
  expect(boltLevel(assessHour(starHour(0, 'night', 0, { 'storm-level': 2 }), v7))).toBe(2);
  expect(boltLevel(assessHour(starHour('hazard', 'storm', 0, { 'storm-level': 0 }), v7))).toBeNull();
  // Level 1 (dry lightning) surfaces as a storm hazard even when rain is 0.
  const dryLightning = assessHour(starHour('hazard', 'storm', STAR_FLAG_STORM, { 'precip-rate': 0, 'storm-level': 1 }), v13);
  expect(dryLightning.stormLevel).toEqual({ kind: 'level', level: 1 });
  expect(dryLightning.hazards).toEqual([{ id: 'storm', level: 1 }]);
  expect(boltLevel(dryLightning)).toBe(1);
  expect(checkedHour(dryLightning)).toBe('warning');
  expect(stormWord(1)).toBe('Dry lightning');
});

it('makes a ring hour a storm-ring hazard and keeps a storm or showers cell from naming its own ring', () => {
  const ring = assessHour(starHour(1, 'storm-nearby', STAR_FLAG_STORM), v7);
  expect(ring).toMatchObject({ status: 'valid', stars: 1, limit: 'storm-nearby', hazards: [{ id: 'storm-ring' }] });
  expect(ids(assessHour(starHour(2, 'storms', STAR_FLAG_STORM), v7))).toEqual(['storm-ring']);
  for (const factor of ['storm', 'showers', 'storm-nearby'] as const) expect(ids(assessHour(starHour('hazard', factor, STAR_FLAG_STORM | STAR_FLAG_WET), v7))).toEqual([factor]);
  // An unrated hour has no reason.
  expect(assessHour(starHour('unavailable', 'climb', STAR_FLAG_STORM | STAR_FLAG_WET), v7)).toMatchObject({ limit: null, hazards: [], advisories: [], missing: [] });
});

it('withholds flight windows when a weather check was never read', () => {
  const layers = { 'wind-gust-10m': 3, 'precip-rate': 0, 'cape-jkg': 0, 'storm-level': 0 };
  const check = (values: Record<string, number>) => checkedHour(assessHour(starHour(4, 'climb', 0, values), v13));
  expect(check(layers)).toBe('clear');
  for (const key of Object.keys(layers)) {
    const partial: Record<string, number> = { ...layers };
    delete partial[key];
    expect(check(partial)).toBe('unknown');
  }
  expect(checkedHour(assessHour(starHour('hazard', 'gusts'), v13))).toBe('warning');
});

it('names the raw reads and the checks it could not make', () => {
  const hour = assessHour(starHour(3, 'climb', 0, { 'wind-gust-10m': 10, 'precip-rate': 0.8, 'cape-jkg': null, 'storm-level': null }), v7);
  expect(hour.gust).toEqual({ state: 'value', kmh: 36 });
  expect(hour.rain).toEqual({ state: 'value', mmPerHour: 0.8 });
  expect(hour.cape).toEqual({ state: 'missing' });
  expect(hour.stormLevel).toEqual({ kind: 'unknown' });
  expect(hour.missing).toEqual(['cape', 'storm']);
  expect(assessHour(starHour(3, 'climb', 0, { 'cape-jkg': 450 }), v7).cape).toEqual({ state: 'value', jkg: 450 });
  expect(assessHour(starHour(3, 'climb', 0, { 'wind-gust-10m': null, 'precip-rate': null }), v7).missing).toEqual(['gust', 'rain']);
  expect(assessHour(starHour(3, null), v7).missing).toEqual(['reason']);
  expect(assessHour(starHour('hazard', null), v7)).toMatchObject({ limit: null, hazards: [], missing: ['reason'] });
  // A code that decodes to a factor index this client does not know (a later writer's) is no reason either.
  expect(assessHour(starHour(3, 20), v7)).toMatchObject({ status: 'valid', factor: null, limit: null, missing: ['reason'] });
  expect(assessHour(starHour('hazard', 20), v7)).toMatchObject({ factor: null, hazards: [], missing: ['reason'] });
  expect(assessHour({ layers: {} }, null)).toMatchObject({ status: 'unavailable', stars: null, windChecks: 'unknown' });
  expect(hourStars(starHour('hazard', 'gusts'))).toEqual({ status: 'hazard', stars: null });
});

it('reads every wind hazard and the wind-profile check from reason bits 8-11 on star method v8 only', () => {
  const winds = starHour('hazard', 'rain', STAR_FLAG_WET, {}, 1 | 2 | 4 | 8);
  expect(assessHour(winds, v8)).toMatchObject({ windChecks: 'read', missing: ['wind-profile'] });
  expect(ids(assessHour(winds, v8))).toEqual(['rain', 'wind-low', 'gusts', 'wind-aloft']);
  // The writer's first wind hazard keeps its place after the storm.
  expect(ids(assessHour(starHour('hazard', 'gusts', STAR_FLAG_STORM, {}, 1 | 2), v8))).toEqual(['storm-ring', 'gusts', 'wind-low']);
  // On v7 the bits are absent, so the set and the profile check are unknown.
  expect(assessHour(winds, v7)).toMatchObject({ windChecks: 'unknown', missing: [] });
  expect(ids(assessHour(winds, v7))).toEqual(['rain']);
  expect(assessHour(starHour(3, 'climb', 0, {}, 8), v8).missing).toEqual(['wind-profile']);
  // The version is parsed from the star method's id; later versions and the model-levels id read too, any other shape does not.
  for (const id of ['native-star-rating-v9', 'native-star-rating-model-levels-v8']) expect(assessHour(winds, withStarMethod(id)).windChecks).toBe('read');
  for (const id of ['native-star-rating-v7', 'native-star-rating-model-levels-v7', 'star-rating-v8', 'native-star-rating-v8-beta'])
    expect(assessHour(winds, withStarMethod(id)).windChecks).toBe('unknown');
});

it('decodes lowCloud from bit 12 on star method v13+ and falls back to factor on retained v7-v12 builds (#689)', () => {
  // v13+ reads STAR_CHECK_LOW_CLOUD even when another cap or hazard wins the factor.
  for (const id of ['native-star-rating-v13', 'native-star-rating-model-levels-v13', 'native-star-rating-v14', 'native-star-rating-model-levels-v14']) {
    const b = withStarMethod(id);
    expect(assessHour(starHour(1.5, 'climb', 0, {}, STAR_CHECK_LOW_CLOUD), b)).toMatchObject({ factor: 'climb', lowCloud: true });
    expect(assessHour(starHour(1.5, 'height', 0, {}, STAR_CHECK_LOW_CLOUD), b)).toMatchObject({ factor: 'height', lowCloud: true });
    expect(assessHour(starHour(1.5, 'rain', STAR_FLAG_WET, {}, STAR_CHECK_LOW_CLOUD), b)).toMatchObject({ factor: 'rain', lowCloud: true });
    expect(assessHour(starHour(1, 'gusts', 0, {}, STAR_CHECK_LOW_CLOUD), b)).toMatchObject({ factor: 'gusts', lowCloud: true });
    expect(assessHour(starHour(1.5, 'storms', STAR_FLAG_UNSTABLE, {}, STAR_CHECK_LOW_CLOUD), b)).toMatchObject({ factor: 'storms', lowCloud: true });
    // Without bit 12, unconfirmed 3★ low-cloud withholding does not mark lowCloud true on v13+.
    expect(assessHour(starHour(3, 'low-cloud', 0, {}, 0), b)).toMatchObject({ factor: 'low-cloud', lowCloud: false });
  }
  expect(assessHour(starHour('unavailable', 'low-cloud', 0, {}, STAR_CHECK_LOW_CLOUD), v13).lowCloud).toBe(false);

  // Retained v7-v12 builds (and null build) ignore bit 12 and fall back to factor === 'low-cloud'.
  for (const retained of [v7, v8, withStarMethod('native-star-rating-v11'), v12, withStarMethod('native-star-rating-model-levels-v12'), null]) {
    expect(assessHour(starHour(1.5, 'climb', 0, {}, STAR_CHECK_LOW_CLOUD), retained).lowCloud).toBe(false);
    expect(assessHour(starHour(2, 'low-cloud', 0, {}, 0), retained).lowCloud).toBe(true);
  }
});

it('separates softened wind and gust cautions from hard hazards on v19 while preserving v18 44 km/h hard gusts (#1022)', () => {
  const v18 = withStarMethod('native-star-rating-v18');
  const gust46 = starHour(0.5, 'gusts', 0, { 'wind-gust-10m': 46 / 3.6, 'precip-rate': 0, 'storm-level': 0 }, STAR_CHECK_GUSTS);
  expect(hourStars(gust46, build)).toEqual({ status: 'valid', stars: 0.5 });
  expect(assessHour(gust46, build)).toMatchObject({ status: 'valid', stars: 0.5, hazards: [], cautions: ['gusts'] });
  expect(hourStars(gust46, v18)).toEqual({ status: 'hazard', stars: null });
  expect(assessHour(gust46, v18)).toMatchObject({ status: 'hazard', stars: null, hazards: [{ id: 'gusts' }], cautions: [] });

  const gust50 = starHour(0.5, 'gusts', 0, { 'wind-gust-10m': 50 / 3.6, 'precip-rate': 0, 'storm-level': 0 }, STAR_CHECK_GUSTS);
  expect(assessHour(gust50, build)).toMatchObject({ status: 'hazard', stars: null, hazards: [{ id: 'gusts' }], cautions: [] });

  const softenedAloft = starHour(0.5, 'wind-aloft', 0, { 'wind-gust-10m': 18 / 3.6, 'precip-rate': 0, 'storm-level': 0 }, STAR_CHECK_WIND_ALOFT | STAR_CHECK_WIND_LOW);
  expect(assessHour(softenedAloft, build)).toMatchObject({
    status: 'valid', stars: 0.5, hazards: [], cautions: ['wind-aloft', 'wind-low']
  });
  expect(checkedHour(assessHour(softenedAloft, build))).toBe('clear');

  // Sub-hazard 42 km/h gust on a v19 rain hazard hour omits STAR_CHECK_GUSTS (hard wind bits only on hazard cells) and surfaces as a caution when wind-gust-10m is read (hard on v18).
  const rainWith42Gust = starHour('hazard', 'rain', 0, { 'wind-gust-10m': 42 / 3.6, 'precip-rate': 1.4, 'storm-level': 0 }, 0);
  expect(assessHour(rainWith42Gust, build)).toMatchObject({ status: 'hazard', hazards: [{ id: 'rain' }], cautions: ['gusts'] });
  const v18RainWith42Gust = starHour('hazard', 'rain', 0, { 'wind-gust-10m': 42 / 3.6, 'precip-rate': 1.4, 'storm-level': 0 }, STAR_CHECK_GUSTS);
  expect(assessHour(v18RainWith42Gust, v18)).toMatchObject({ status: 'hazard', hazards: [{ id: 'rain' }, { id: 'gusts' }], cautions: [] });
  // On v19 hazard cells, set wind/gust check bits represent simultaneous hard wind/gust hazards (preserved for route-pack even when wind-gust-10m is unread).
  const unreadHardGustRain = starHour('hazard', 'rain', 0, { 'precip-rate': 1.4, 'storm-level': 0 }, STAR_CHECK_GUSTS | STAR_CHECK_WIND_ALOFT);
  expect(assessHour(unreadHardGustRain, build)).toMatchObject({ status: 'hazard', hazards: [{ id: 'rain' }, { id: 'gusts' }, { id: 'wind-aloft' }], cautions: [] });

  // Bilinear rain crossing 1.0 mm/h on a softened valid ½★ wind-aloft cell reports rain as the hazard and wind-aloft as a caution, while incomplete wind profiles stay hard hazards.
  const bilinearRainOnSoftWind = starHour(0.5, 'wind-aloft', 0, { 'wind-gust-10m': 20 / 3.6, 'precip-rate': 1.2, 'storm-level': 0 }, STAR_CHECK_WIND_ALOFT);
  expect(assessHour(bilinearRainOnSoftWind, build)).toMatchObject({ status: 'hazard', hazards: [{ id: 'rain' }], cautions: ['wind-aloft'] });
  const rainWith52Gust = starHour('hazard', 'rain', 0, { 'wind-gust-10m': 52 / 3.6, 'precip-rate': 1.4, 'storm-level': 0 }, STAR_CHECK_GUSTS);
  expect(assessHour(rainWith52Gust, build)).toMatchObject({ status: 'hazard', hazards: [{ id: 'rain' }, { id: 'gusts' }], cautions: [] });
});
