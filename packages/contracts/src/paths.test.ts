import { describe, expect, it } from 'vitest';
import { legacyRoutePackUrls, routePackPath, runPath } from './paths.js';

describe('route-pack paths', () => {
  const root = `https://api.test${runPath({ model: 'gfs', buildId: 'build-a' })}`;

  it('formats single-block route-pack paths with a literal comma for v2 and unversioned v1', () => {
    expect(routePackPath(root, '90,45', 1)).toBe(`${root}/route-pack?block=90,45&day=1&version=2`);
    expect(routePackPath(root, [90, 45], 1, 2)).toBe(`${root}/route-pack?block=90,45&day=1&version=2`);
    expect(routePackPath(root, [90, 45], 1, 1)).toBe(`${root}/route-pack?block=90,45&day=1`);
  });

  it('derives literal-first and percent-escaped legacy keys only for single-block version=2 URLs', () => {
    const literal = `${root}/route-pack?block=90,45&day=1`;
    const escaped = `${root}/route-pack?block=90%2C45&day=1`;

    expect(legacyRoutePackUrls(`${literal}&version=2`)).toEqual([literal, escaped]);
    expect(legacyRoutePackUrls(new URL(`${literal}&version=2`))).toEqual([literal, escaped]);
    expect(legacyRoutePackUrls(`${escaped}&version=2`)).toEqual([literal, escaped]);
    expect(legacyRoutePackUrls(`${root}/route-pack?block=90%2c45&day=1&version=2`)).toEqual([literal, escaped]);
    expect(legacyRoutePackUrls(`${root}/route-pack?version=2&block=90,45&day=1`)).toEqual([literal, escaped]);
    expect(legacyRoutePackUrls(`${root}/route-pack?block=90,45&version=2&day=1`)).toEqual([literal, escaped]);

    // Preserves non-default origins verbatim.
    const otherRoot = `https://other.test${runPath({ model: 'gfs', buildId: 'build-a' })}`;
    expect(legacyRoutePackUrls(`${otherRoot}/route-pack?block=90,45&day=1&version=2`)).toEqual([
      `${otherRoot}/route-pack?block=90,45&day=1`,
      `${otherRoot}/route-pack?block=90%2C45&day=1`
    ]);

    // Deduplicates when no comma is present and strips trailing ? when version was the only param.
    expect(legacyRoutePackUrls(`${root}/route-pack?version=2`)).toEqual([`${root}/route-pack`]);
    expect(legacyRoutePackUrls(`${root}/route-pack?day=1&version=2`)).toEqual([`${root}/route-pack?day=1`]);

    // Rejects non-transitions, other versions, duplicate versions, batch endpoints, and other routes.
    for (const ignored of [
      literal,
      escaped,
      `${literal}&version=1`,
      `${literal}&version=3`,
      `${literal}&version=20`,
      `${literal}&otherversion=2`,
      `${literal}&version=2&version=2`,
      `${literal}&version=2&version=1`,
      `${root}/route-packs?blocks=90,45;91,45&day=1&version=2`,
      `${root}/sample?block=90,45&day=1&version=2`,
      `${root}/not-route-pack?block=90,45&day=1&version=2`
    ]) {
      expect(legacyRoutePackUrls(ignored), ignored).toEqual([]);
    }
  });
});
