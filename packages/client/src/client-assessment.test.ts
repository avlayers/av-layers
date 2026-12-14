import { expect, it } from 'vitest';
import { STAR_FLAG_STORM, STAR_FLAG_UNSTABLE, STAR_FLAG_WET } from '@av/soaring';
import { fixtureBuild } from '../../../tests/forecast-fixture';
import { starHour } from '../../../tests/hour-fixture';
import type { PinnedBuild } from './client-types';
import { assessHour, boltLevel, hourStars } from './client-assessment';

const build = fixtureBuild({ layers: ['usable-lift-msl', 'star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'storm-level'] });
/** The same build as a star method v8 writer publishes it. */
const v8: PinnedBuild = { ...build, manifest: { ...build.manifest, descriptors: { ...build.manifest.descriptors, layers: { ...build.manifest.descriptors.layers,
  'star-rating': { ...build.manifest.descriptors.layers['star-rating'], methodId: build.manifest.descriptors.layers['star-rating'].methodId.replace(/-v\d+$/, '-v8') } } } } };
const ids = (hour: ReturnType<typeof assessHour>) => hour.hazards.map(hazard => hazard.id);

it('reads the star cell, its limit and the hazards, storm first', () => {
  expect(build.manifest.descriptors.layers['star-rating'].methodId).toMatch(/-v7$/);
  const rated = assessHour(starHour(3.55, 'climb', STAR_FLAG_UNSTABLE | STAR_FLAG_WET), build);
  expect(rated).toMatchObject({ status: 'valid', stars: 3.5, limit: 'climb', hazards: [], advisories: ['unstable', 'wet'], missing: [], windChecks: 'unknown',
    gust: { state: 'unread' }, rain: { state: 'unread' }, stormLevel: { kind: 'absent' },
    source: { modelId: 'gfs', buildId: build.manifest.buildId, frame: 'f003', footprint: 'nearest-native' } });
  // Nothing limits 5 stars.
  expect(assessHour(starHour(5, 'climb'), build).limit).toBeNull();
  expect(assessHour(starHour(2, 'storms'), build).advisories).toEqual(['storm-risk']);
  // A hazard's factor follows the storm: the ring, then the bolt's level.
  expect(assessHour(starHour('hazard', 'gusts', STAR_FLAG_STORM, { 'storm-level': 3 }), build).hazards)
    .toEqual([{ id: 'storm', level: 3 }, { id: 'storm-ring' }, { id: 'gusts' }]);
  expect(assessHour(starHour('hazard', 'storm', STAR_FLAG_STORM, { 'storm-level': 0 }), build).hazards).toEqual([{ id: 'storm', level: null }]);
  expect(boltLevel(assessHour(starHour(0, 'night', 0, { 'storm-level': 2 }), build))).toBe(2);
  expect(boltLevel(assessHour(starHour('hazard', 'storm', 0, { 'storm-level': 0 }), build))).toBeNull();
});

it('makes a ring hour a storm-ring hazard and keeps a storm or showers cell from naming its own ring', () => {
  const ring = assessHour(starHour(1, 'storm-nearby', STAR_FLAG_STORM), build);
  expect(ring).toMatchObject({ status: 'valid', stars: 1, limit: 'storm-nearby', hazards: [{ id: 'storm-ring' }] });
  expect(ids(assessHour(starHour(2, 'storms', STAR_FLAG_STORM), build))).toEqual(['storm-ring']);
  for (const factor of ['storm', 'showers', 'storm-nearby'] as const) expect(ids(assessHour(starHour('hazard', factor, STAR_FLAG_STORM | STAR_FLAG_WET), build))).toEqual([factor]);
  // An unrated hour has no reason.
  expect(assessHour(starHour('unavailable', 'climb', STAR_FLAG_STORM | STAR_FLAG_WET), build)).toMatchObject({ limit: null, hazards: [], advisories: [], missing: [] });
});

it('names the raw reads and the checks it could not make', () => {
  const hour = assessHour(starHour(3, 'climb', 0, { 'wind-gust-10m': 10, 'precip-rate': 0.8, 'cape-jkg': null, 'storm-level': null }), build);
  expect(hour.gust).toEqual({ state: 'value', kmh: 36, support: 'instant' });
  expect(hour.rain).toEqual({ state: 'value', mmPerHour: 0.8 });
  expect(hour.stormLevel).toEqual({ kind: 'unknown' });
  expect(hour.missing).toEqual(['cape', 'storm']);
  expect(assessHour(starHour(3, 'climb', 0, { 'wind-gust-10m': null, 'precip-rate': null }), build).missing).toEqual(['gust', 'rain']);
  expect(assessHour(starHour(3, null), build).missing).toEqual(['reason']);
  expect(assessHour(starHour('hazard', null), build)).toMatchObject({ limit: null, hazards: [], missing: ['reason'] });
  const icon = fixtureBuild({ model: 'icon-eu', layers: ['usable-lift-msl', 'wind-gust-10m'] });
  expect(assessHour(starHour(3, 'climb', 0, { 'wind-gust-10m': 10 }), icon).gust).toMatchObject({ support: 'interval-max' });
  expect(assessHour({ layers: {} }, null)).toMatchObject({ status: 'unavailable', stars: null, source: null, windChecks: 'unknown' });
  expect(hourStars(starHour('hazard', 'gusts'))).toEqual({ status: 'hazard', stars: null });
});

it('reads every wind hazard and the wind-profile check from reason bits 8-11 on star method v8 only', () => {
  // Bits 8-11 sit at flags 8, 16, 32 and 64 above the reason's factor.
  const winds = starHour('hazard', 'rain', STAR_FLAG_WET | 8 | 16 | 32 | 64);
  expect(assessHour(winds, v8)).toMatchObject({ windChecks: 'read', missing: ['wind-profile'] });
  expect(ids(assessHour(winds, v8))).toEqual(['rain', 'wind-low', 'gusts', 'wind-aloft']);
  // The writer's first wind hazard keeps its place after the storm.
  expect(ids(assessHour(starHour('hazard', 'gusts', STAR_FLAG_STORM | 8 | 16), v8))).toEqual(['storm-ring', 'gusts', 'wind-low']);
  // On v7 the bits are absent, so the set and the profile check are unknown.
  expect(assessHour(winds, build)).toMatchObject({ windChecks: 'unknown', missing: [] });
  expect(ids(assessHour(winds, build))).toEqual(['rain']);
  expect(assessHour(starHour(3, 'climb', 64), v8).missing).toEqual(['wind-profile']);
});
