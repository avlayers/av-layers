import { expect, it } from 'vitest';
import { STAR_FLAG_STORM, STAR_FLAG_UNSTABLE, STAR_FLAG_WET } from '@av/soaring';
import { fixtureBuild } from '../../../tests/forecast-fixture';
import { starHour } from '../../../tests/hour-fixture';
import type { PinnedBuild } from './client-types';
import { assessHour, boltLevel, hourStars, uncheckedText } from './client-assessment';

const build = fixtureBuild({ layers: ['usable-lift-msl', 'star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'storm-level'] });
/** The same build as a star method v8 writer publishes it. */
const withStarMethod = (methodId: string): PinnedBuild => ({ ...build, manifest: { ...build.manifest, descriptors: { ...build.manifest.descriptors, layers: { ...build.manifest.descriptors.layers,
  'star-rating': { ...build.manifest.descriptors.layers['star-rating'], methodId } } } } });
const v8 = withStarMethod('native-star-rating-v8'), v7 = withStarMethod('native-star-rating-v7');
const ids = (hour: ReturnType<typeof assessHour>) => hour.hazards.map(hazard => hazard.id);

it('reads the star cell, its limit and the hazards, storm first', () => {
  const rated = assessHour(starHour(3.55, 'climb', STAR_FLAG_UNSTABLE | STAR_FLAG_WET), v7);
  expect(rated).toMatchObject({ status: 'valid', stars: 3.5, factor: 'climb', limit: 'climb', hazards: [], advisories: ['unstable', 'wet'], missing: [], windChecks: 'unknown',
    gust: { state: 'unread' }, rain: { state: 'unread' }, stormLevel: { kind: 'absent' } });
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
});

it('makes a ring hour a storm-ring hazard and keeps a storm or showers cell from naming its own ring', () => {
  const ring = assessHour(starHour(1, 'storm-nearby', STAR_FLAG_STORM), v7);
  expect(ring).toMatchObject({ status: 'valid', stars: 1, limit: 'storm-nearby', hazards: [{ id: 'storm-ring' }] });
  expect(ids(assessHour(starHour(2, 'storms', STAR_FLAG_STORM), v7))).toEqual(['storm-ring']);
  for (const factor of ['storm', 'showers', 'storm-nearby'] as const) expect(ids(assessHour(starHour('hazard', factor, STAR_FLAG_STORM | STAR_FLAG_WET), v7))).toEqual([factor]);
  // An unrated hour has no reason.
  expect(assessHour(starHour('unavailable', 'climb', STAR_FLAG_STORM | STAR_FLAG_WET), v7)).toMatchObject({ limit: null, hazards: [], advisories: [], missing: [] });
});

it('names the raw reads and the checks it could not make', () => {
  const hour = assessHour(starHour(3, 'climb', 0, { 'wind-gust-10m': 10, 'precip-rate': 0.8, 'cape-jkg': null, 'storm-level': null }), v7);
  expect(hour.gust).toEqual({ state: 'value', kmh: 36 });
  expect(hour.rain).toEqual({ state: 'value', mmPerHour: 0.8 });
  expect(hour.stormLevel).toEqual({ kind: 'unknown' });
  expect(hour.missing).toEqual(['cape', 'storm']);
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

it('names the checks an hour could not make, less a storm level a storm hazard already names and every check at night', () => {
  const text = (stars: Parameters<typeof starHour>[0], factor: Parameters<typeof starHour>[1], flags: number, layers: Record<string, number | null>) => uncheckedText(assessHour(starHour(stars, factor, flags, layers), build));
  expect(text(3, 'climb', 0, { 'wind-gust-10m': 5, 'precip-rate': 0, 'storm-level': 0 })).toBeNull();
  expect(text(3, 'hazard-data-missing', 0, { 'wind-gust-10m': null })).toBe('No gust data');
  expect(text(3, 'hazard-data-missing', 0, { 'wind-gust-10m': null, 'precip-rate': null })).toBe('No gust or rain data');
  expect(text(2, 'climb', 0, { 'precip-rate': 0.5, 'cape-jkg': null, 'storm-level': null })).toBe('No CAPE or storm data');
  expect(text(2, 'climb', 0, { 'wind-gust-10m': null, 'precip-rate': null, 'cape-jkg': null, 'storm-level': null })).toBe('No gust, rain, CAPE or storm data');
  // A ring or a storm already shows the storm; the other checks stay.
  expect(text(1, 'storm-nearby', STAR_FLAG_STORM, { 'storm-level': null, 'wind-gust-10m': null })).toBe('No gust data');
  expect(text('hazard', 'storm', 0, { 'storm-level': null })).toBeNull();
  expect(text(0, 'night', 0, { 'storm-level': null, 'wind-gust-10m': null })).toBeNull();
  // An unreadable reason has its own word ("Missing data" on the card).
  expect(text(3, 31, 0, {})).toBeNull();
});
