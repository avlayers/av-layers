import { describe, expect, it, vi } from 'vitest';

const geomSpy = vi.hoisted(() => ({ distanceCalls: 0 }));
vi.mock('@av/contracts/geometry', async original => {
  const actual = await original<typeof import('@av/contracts/geometry')>();
  return {
    ...actual,
    distanceM: (...args: Parameters<typeof actual.distanceM>) => {
      geomSpy.distanceCalls++;
      return actual.distanceM(...args);
    }
  };
});

import { distanceM } from '@av/contracts/geometry';
import type { Turnpoint } from '@av/client/route/model';
import { buildFaiOverlay, closingCircleRing, createFaiMapOverlay, destination, FAI_MIN_SHARE, faiSectorRing, formatAirDuration, scoreRoute, taskBadge, taskLabel } from './route-fai';

describe('scoreRoute', () => {
  it('scores a 2-point route as open distance with no sectors or closing rings', () => {
    const a: Turnpoint = { lat: 38.9, lon: -77.3 };
    const b: Turnpoint = { lat: 38.9, lon: -77.1 };
    const s = scoreRoute([a, b]);
    expect(s.kind).toBe('open');
    expect(s.closed).toBe(false);
    expect(s.multiplier).toBe(1);
    expect(s.triangle).toBeNull();
    expect(s.closingCenter).toBeNull();
    expect(s.points).toBeCloseTo(s.totalDistanceM / 1000, 5);
  });

  it('scores a closed equilateral triangle as 1.6x Closed FAI with both 20% and 5% rings', () => {
    const origin: Turnpoint = { lat: 46.5, lon: 7.9 };
    const [lon1, lat1] = destination(origin, 0, 20_000);
    const [lon2, lat2] = destination(origin, Math.PI / 3, 20_000);
    const pts: Turnpoint[] = [origin, { lat: lat1, lon: lon1 }, { lat: lat2, lon: lon2 }, origin];
    const s = scoreRoute(pts);
    expect(s.kind).toBe('fai');
    expect(s.closed).toBe(true);
    expect(s.multiplier).toBe(1.6);
    expect(s.scoredDistanceM).toBeCloseTo(60_000, -2);
    expect(s.points).toBeCloseTo((s.scoredDistanceM / 1000) * 1.6, 4);
    expect(s.closingRadius20M).toBeCloseTo(s.trianglePerimeterM * 0.2, 2);
    expect(s.closingRadius5M).toBeCloseTo(s.trianglePerimeterM * 0.05, 2);
    expect(taskLabel(s)).toBe('Closed FAI');
    expect(taskBadge(s)).toBe('FAI');
  });

  it('scores a 3-point flat triangle without a 5% inner ring (which would collapse to O&R)', () => {
    const start: Turnpoint = { lat: 38.938, lon: -77.265 }; // Wolf Trap
    const tp1: Turnpoint = { lat: 38.885, lon: -77.385 };   // Chantilly (~12 km)
    const tp2: Turnpoint = { lat: 38.958, lon: -77.310 };   // Hunter Mill (~4.5 km from start)
    const { score: s, collection } = buildFaiOverlay([start, tp1, tp2]);
    expect(s.kind).toBe('flat');
    expect(s.closed).toBe(false);
    expect(s.multiplier).toBe(1.2);
    expect(s.scoredDistanceM).toBeCloseTo(s.totalDistanceM, 1);
    expect(s.points).toBeCloseTo((s.scoredDistanceM / 1000) * 1.2, 4);
    expect(s.closingRadius5M).toBe(0);
    expect(collection.features.filter(f => f.properties?.kind === 'closing-5')).toHaveLength(0);
    expect(collection.features.filter(f => f.properties?.kind === 'closing-20')).toHaveLength(1);
    expect(taskLabel(s)).toBe('Flat triangle');
    expect(taskBadge(s)).toBe('Flat');
  });

  it('scores a closed triangle preceded by an entry leg from launch and centers rings on the triangle start', () => {
    const launch: Turnpoint = { lat: 46.35, lon: 7.9 };
    const tp1: Turnpoint = { lat: 46.5, lon: 7.9 }; // ~16.7 km north of launch
    const [lon2, lat2] = destination(tp1, 0, 20_000);
    const [lon3, lat3] = destination(tp1, Math.PI / 3, 20_000);
    const s = scoreRoute([launch, tp1, { lat: lat2, lon: lon2 }, { lat: lat3, lon: lon3 }, tp1]);
    expect(s.kind).toBe('fai');
    expect(s.closed).toBe(true);
    expect(s.multiplier).toBe(1.6);
    expect(s.closingGapM).toBeCloseTo(0, 3);
    expect(s.closingCenter).toEqual(tp1);
  });

  it('caps the open-distance baseline at 3 interior turnpoints so curved multi-point flat triangles still score', () => {
    // 9-point zigzag narrow flat triangle (~38 km inscribed, 3.5 km gap, ~44 km raw polyline; every triple has shortest leg <28%)
    const origin: Turnpoint = { lat: 46.5, lon: 7.9 };
    const [lon1, lat1] = destination(origin, 0, 18_000);
    const [lon2, lat2] = destination(origin, 0.25, 18_000);
    const [lonF, latF] = destination(origin, Math.PI / 2, 3_500);
    const w = (a: Turnpoint, b: Turnpoint, frac: number, offRad: number, offM: number): Turnpoint => {
      const mid: Turnpoint = { lat: a.lat + (b.lat - a.lat) * frac, lon: a.lon + (b.lon - a.lon) * frac };
      const [lon, lat] = destination(mid, offRad, offM);
      return { lat, lon };
    };
    const tp1: Turnpoint = { lat: lat1, lon: lon1 };
    const tp2: Turnpoint = { lat: lat2, lon: lon2 };
    const fin: Turnpoint = { lat: latF, lon: lonF };
    const pts: Turnpoint[] = [
      origin,
      w(origin, tp1, 0.33, Math.PI / 2, 1_500),
      w(origin, tp1, 0.66, -Math.PI / 2, 1_500),
      tp1,
      w(tp1, tp2, 0.5, 0, 800),
      tp2,
      w(tp2, fin, 0.33, Math.PI / 2, 1_500),
      w(tp2, fin, 0.66, -Math.PI / 2, 1_500),
      fin
    ];
    const s = scoreRoute(pts);
    expect(s.kind).toBe('flat');
    expect(s.triangle).not.toBeNull();
  });

  it('scores a closed flat triangle (<5% gap, <28% shortest leg) as 1.4x Closed flat', () => {
    const origin: Turnpoint = { lat: 46.5, lon: 7.9 };
    const [lon1, lat1] = destination(origin, 0, 30_000);
    const [lon2, lat2] = destination(origin, 0.25, 30_000);
    const s = scoreRoute([origin, { lat: lat1, lon: lon1 }, { lat: lat2, lon: lon2 }, origin]);
    expect(s.kind).toBe('flat');
    expect(s.closed).toBe(true);
    expect(s.multiplier).toBe(1.4);
    expect(taskLabel(s)).toBe('Closed flat');
  });

  it('scores an open-closing FAI triangle (5% < gap <= 20%, min leg >= 28%) as 1.4x FAI triangle', () => {
    const origin: Turnpoint = { lat: 46.5, lon: 7.9 };
    const [lon1, lat1] = destination(origin, 0, 20_000);
    const [lon2, lat2] = destination(origin, Math.PI / 3, 20_000);
    const [lonF, latF] = destination(origin, Math.PI / 2, 7_000);
    const s = scoreRoute([origin, { lat: lat1, lon: lon1 }, { lat: lat2, lon: lon2 }, { lat: latF, lon: lonF }]);
    expect(s.kind).toBe('fai');
    expect(s.closed).toBe(false);
    expect(s.multiplier).toBe(1.4);
    expect(s.scoredDistanceM).toBeCloseTo(s.trianglePerimeterM - s.closingGapM, 1);
    expect(taskLabel(s)).toBe('FAI triangle');
  });

  it('treats a 2-vertex out-and-return [A, B, A] as open distance with no sectors or closing rings', () => {
    const a: Turnpoint = { lat: 46.5, lon: 7.9 };
    const b: Turnpoint = { lat: 46.7, lon: 7.9 };
    const { score, collection } = buildFaiOverlay([a, b, a]);
    expect(score.kind).toBe('open');
    expect(score.multiplier).toBe(1);
    expect(score.triangle).toBeNull();
    expect(score.closingCenter).toBeNull();
    expect(collection.features).toHaveLength(0);
  });

  it('draws no sectors or closing rings on an unclosed 3-point open route', () => {
    const a: Turnpoint = { lat: 46.5, lon: 7.9 };
    const b: Turnpoint = { lat: 46.6, lon: 8.1 };
    const c: Turnpoint = { lat: 46.8, lon: 8.2 };
    const { score, collection } = buildFaiOverlay([a, b, c]);
    expect(score.kind).toBe('open');
    expect(score.triangle).toBeNull();
    expect(score.closingCenter).toBeNull();
    expect(collection.features).toHaveLength(0);
    expect(taskLabel(score)).toBe('Open distance');
  });

  it('keeps all 3 sectors and closing rings in one world copy across the antimeridian', () => {
    const a: Turnpoint = { lat: -16.8, lon: 179.95 };
    const [lon1, lat1] = destination(a, Math.PI / 4, 20_000);
    const [lon2, lat2] = destination(a, (3 * Math.PI) / 4, 20_000);
    const wrap = (lon: number) => ((lon + 180) % 360 + 360) % 360 - 180;
    const { collection } = buildFaiOverlay([a, { lat: lat1, lon: wrap(lon1) }, { lat: lat2, lon: wrap(lon2) }, a]);
    expect(collection.features).toHaveLength(5);
    for (const f of collection.features) {
      const coords = (f.geometry as GeoJSON.Polygon).coordinates[0]!;
      for (const [lon] of coords) expect(Math.abs(lon! - a.lon)).toBeLessThan(10);
    }
  });
});

describe('faiSectorRing', () => {
  it('traces the exact 28% minimum-leg-ratio boundary around base (a, b)', () => {
    const a: Turnpoint = { lat: 46.5, lon: 7.8 };
    const b: Turnpoint = { lat: 46.5, lon: 8.1 };
    const toward: Turnpoint = { lat: 46.7, lon: 7.95 };
    const ring = faiSectorRing(a, b, toward, 16);
    expect(ring).not.toBeNull();
    const base = distanceM(a, b);
    for (const [lon, lat] of ring!) {
      const p: Turnpoint = { lat, lon };
      const da = distanceM(a, p);
      const db = distanceM(b, p);
      const minShare = Math.min(base, da, db) / (base + da + db);
      expect(minShare).toBeCloseTo(FAI_MIN_SHARE, 3);
      expect(lat).toBeGreaterThan(a.lat);
    }
  });
});

describe('closingCircleRing', () => {
  it('places every vertex at the requested geodesic radius', () => {
    const center: Turnpoint = { lat: 38.9, lon: -77.3 };
    const ring = closingCircleRing(center, 4320, 32);
    expect(ring).not.toBeNull();
    expect(ring).toHaveLength(33);
    for (const [lon, lat] of ring!) {
      expect(distanceM(center, { lat, lon })).toBeCloseTo(4320, 0);
    }
  });
});

describe('formatAirDuration', () => {
  it('formats milliseconds as H:MM and handles invalid durations', () => {
    expect(formatAirDuration(0)).toBe('—');
    expect(formatAirDuration(NaN)).toBe('—');
    expect(formatAirDuration(Infinity)).toBe('—');
    expect(formatAirDuration(64 * 60_000)).toBe('1:04');
    expect(formatAirDuration(42 * 60_000)).toBe('0:42');
    expect(formatAirDuration(185 * 60_000)).toBe('3:05');
  });
});

describe('createFaiMapOverlay score cache', () => {
  it('shares cached score across score() and update() without skipping map updates, handles 0/1-point routes, mutations, and remove()', () => {
    const origin: Turnpoint = { lat: 46.5, lon: 7.9 };
    const [lon1, lat1] = destination(origin, 0, 20_000);
    const [lon2, lat2] = destination(origin, Math.PI / 3, 20_000);
    const triPts: Turnpoint[] = [origin, { lat: lat1, lon: lon1 }, { lat: lat2, lon: lon2 }, origin];
    const twoPts: Turnpoint[] = [origin, { lat: lat1, lon: lon1 }];

    const setData = vi.fn();
    const fakeMap = {
      getSource: (id: string) => id === 'av-route-fai' ? { setData } : undefined,
      getLayer: () => undefined,
      addSource: vi.fn(),
      addLayer: vi.fn(),
      removeLayer: vi.fn(),
      removeSource: vi.fn()
    };

    const overlay = createFaiMapOverlay();

    // Empty and 1-point routes cache cleanly and still update map source.
    const emptyScore = overlay.score([]);
    expect(emptyScore.totalDistanceM).toBe(0);
    expect(emptyScore.kind).toBe('open');
    expect(overlay.score([])).toBe(emptyScore);
    const oneScore = overlay.score([origin]);
    expect(oneScore.totalDistanceM).toBe(0);
    expect(overlay.score([origin])).toBe(oneScore);
    overlay.update(fakeMap as never, [origin]);
    expect(setData).toHaveBeenCalledTimes(1);

    // 2-point route: score() caches exact object; update() reuses precomputed score (zero distanceM calls) and updates GeoJSON.
    geomSpy.distanceCalls = 0;
    const s2 = overlay.score(twoPts);
    expect(geomSpy.distanceCalls).toBeGreaterThan(0);
    geomSpy.distanceCalls = 0;
    expect(overlay.score(twoPts)).toBe(s2);
    overlay.update(fakeMap as never, twoPts);
    expect(setData).toHaveBeenCalledTimes(2);
    expect(geomSpy.distanceCalls).toBe(0);
    expect(overlay.score(twoPts)).toBe(s2);

    // Triangle route: update() populates cache; subsequent score() returns exact same reference with zero distanceM calls.
    overlay.update(fakeMap as never, triPts);
    expect(setData).toHaveBeenCalledTimes(3);
    geomSpy.distanceCalls = 0;
    const sTri = overlay.score([...triPts]);
    expect(geomSpy.distanceCalls).toBe(0);
    expect(overlay.score(triPts)).toBe(sTri);
    expect(buildFaiOverlay(triPts, sTri).score).toBe(sTri);

    // Coordinate mutation invalidates both score and map caches.
    const mutated: Turnpoint[] = [origin, { lat: lat1 + 0.05, lon: lon1 }, { lat: lat2, lon: lon2 }, origin];
    const sMut = overlay.score(mutated);
    expect(sMut).not.toBe(sTri);
    expect(sMut.totalDistanceM).not.toBeCloseTo(sTri.totalDistanceM, 0);
    overlay.update(fakeMap as never, mutated);
    expect(setData).toHaveBeenCalledTimes(4);
    expect(overlay.score(mutated)).toBe(sMut);

    // remove() invalidates both lastScoreKey and lastMapKey.
    overlay.remove(fakeMap as never);
    const sAfterRemove = overlay.score(mutated);
    expect(sAfterRemove).not.toBe(sMut);
    overlay.update(fakeMap as never, mutated);
    expect(setData).toHaveBeenCalledTimes(5);
  });
});
