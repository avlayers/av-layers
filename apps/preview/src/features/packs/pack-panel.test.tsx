import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderToString } from 'preact-render-to-string';
import { fallbackCycle, hasRoom, heldBoxes, KEEP_TEXT, KeepNote, keepNoted, keepToasted, RowState, scrim, shade, StorageStatus } from './pack-panel';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { SITE_TILES } from '../sites/site-tiles';
import type { Pack, PackBuild } from './pack-store';
import type { Packs } from './packs';

describe('Safari keep line', () => {
  it('is one short line that says what to do', () => {
    expect(KEEP_TEXT).toBe('Add to Home Screen, download there');
    expect(KEEP_TEXT.length).toBeLessThanOrEqual(40);
  });
  it('shows over the sheet in an iOS browser tab while the device holds packs', () => {
    expect(keepNoted(true, 1)).toBe(true);
    expect(keepNoted(true, 0)).toBe(false);
    expect(keepNoted(false, 3)).toBe(false);
  });
  it('follows a download as a toast only when the device held no packs', () => {
    expect(keepToasted(true, 0)).toBe(true);
    expect(keepToasted(true, 1)).toBe(false);
    expect(keepToasted(false, 0)).toBe(false);
  });
  it('renders the line, or nothing', () => {
    const html = renderToString(<KeepNote shown />);
    expect(html).toContain(KEEP_TEXT);
    expect(html).toContain('data-tone="warn"');
    expect(renderToString(<KeepNote shown={false} />)).toBe('');
  });
  it('raises the frame above the line so the note covers none of the area that downloads', () => {
    const css = readFileSync(new URL('./packs.css', import.meta.url), 'utf8');
    const px = (rule: RegExp) => Number(rule.exec(css)?.[1]);
    const sheetTop = px(/\.packs-sheet \{[^}]*?bottom: calc\(env\(safe-area-inset-bottom, 0px\) \+ (\d+)px\)/) + px(/\.packs-sheet \{[^}]*?height: (\d+)px/);
    const lineGap = px(/\.packs-keep \{[^}]*?bottom: calc\(100% \+ (\d+)px\)/);
    const frame = px(/\.packs-frame\[data-keep\] \{ bottom: calc\(env\(safe-area-inset-bottom, 0px\) \+ (\d+)px\)/);
    // A one-line toast is about 44 px tall.
    expect(frame - (sheetTop + lineGap)).toBeGreaterThanOrEqual(44);
  });
});

describe('fallbackCycle', () => {
  const now = Date.parse('2026-12-03T14:00:00.000Z');
  const build = (patch: Partial<PackBuild>): PackBuild => ({
    model: 'gfs', buildId: 'gfs-00z', cycle: '2026-12-03T00:00:00.000Z', throughMs: now + 86_400_000, held: true, ...patch
  });
  const pack = (id: string, builds: PackBuild[]): Pack => ({ id, name: id, bounds: [0, 0, 1, 1], detail: [], createdAt: 0, builds });

  it('returns the pack cycle only when its live model differs from the globally served build', () => {
    const gfs00 = build({ buildId: 'gfs-00z', cycle: '2026-12-03T00:00:00.000Z' });
    const gfs12 = build({ buildId: 'gfs-12z', cycle: '2026-12-03T12:00:00.000Z' });
    const launchA = pack('site:a', [gfs00]), launchB = pack('site:b', [gfs00]), route = pack('route', [gfs12]);
    const all = [launchA, launchB, route];
    expect(fallbackCycle(launchA, all, now)).toBeNull();
    expect(fallbackCycle(route, all, now)).toBe('12Z');
    // A refreshed pack that still holds the served run beside the newer one is not on fallback.
    const refreshed = pack('refreshed', [gfs00, gfs12]);
    expect(fallbackCycle(refreshed, [launchA, launchB, refreshed], now)).toBeNull();
    // Expired or unheld builds produce no fallback cycle.
    expect(fallbackCycle(pack('expired', [build({ throughMs: now - 3_600_001 })]), all, now)).toBeNull();
  });

  it('reports the fallback cycle for multi-model packs when one model matches served and another falls back', () => {
    const gfs00 = build({ model: 'gfs', buildId: 'gfs-00z', cycle: '2026-12-03T00:00:00.000Z' });
    const gfs12 = build({ model: 'gfs', buildId: 'gfs-12z', cycle: '2026-12-03T12:00:00.000Z' });
    const icon00 = build({ model: 'icon-eu', buildId: 'icon-00z', cycle: '2026-12-03T00:00:00.000Z' });
    const icon06 = build({ model: 'icon-eu', buildId: 'icon-06z', cycle: '2026-12-03T06:00:00.000Z' });
    const launchA = pack('site:a', [gfs00, icon00]), launchB = pack('site:b', [gfs00, icon00]);
    // Multi-model route pack: icon-eu matches served 00Z, but gfs holds fallback 12Z.
    const mixed = pack('route', [icon00, gfs12]);
    expect(fallbackCycle(mixed, [launchA, launchB, mixed], now)).toBe('12Z');
    // Both models match served: no fallback label.
    expect(fallbackCycle(launchA, [launchA, launchB, mixed], now)).toBeNull();
    // Both models differ from served: picks the newest fallback cycle.
    const bothFallback = pack('route-both', [icon06, gfs12]);
    expect(fallbackCycle(bothFallback, [launchA, launchB, bothFallback], now)).toBe('12Z');
  });
});

describe('shade and scrim alignment with served run (#699)', () => {
  const now = Date.parse('2026-12-03T14:00:00.000Z');
  const build = (patch: Partial<PackBuild>): PackBuild => ({
    model: 'gfs', buildId: 'gfs-00z', cycle: '2026-12-03T00:00:00.000Z', throughMs: now + 86_400_000, held: true, ...patch
  });
  const pack = (id: string, bounds: Pack['bounds'], builds: PackBuild[], extra: Partial<Pack> = {}): Pack => ({
    id, name: id, bounds, detail: [], whole: true, airspaceTag: AIRSPACE_TAG, siteVersion: SITE_TILES.version, createdAt: 0, builds, ...extra
  });
  const contains = (collection: GeoJSON.FeatureCollection, lon: number, lat: number): boolean =>
    collection.features.some(feature => {
      const ring = (feature.geometry as GeoJSON.Polygon).coordinates[0]!;
      const [west, south] = ring[0]!, [east, north] = ring[2]!;
      return lon > west && lon < east && lat > south && lat < north;
    });

  it('excludes a 12Z-only route pack from shade and dims it in scrim when two launch packs hold 00Z', () => {
    const gfs00 = build({ buildId: 'gfs-00z', cycle: '2026-12-03T00:00:00.000Z' });
    const gfs12 = build({ buildId: 'gfs-12z', cycle: '2026-12-03T12:00:00.000Z' });
    const launchA = pack('site:a', [6, 45, 7, 46], [gfs00]);
    const launchB = pack('site:b', [8, 45, 9, 46], [gfs00]);
    const route = pack('route', [10, 46, 11, 47], [gfs12]);
    const all = [launchA, launchB, route];

    const shaded = shade(all, now);
    expect(contains(shaded, 6.5, 45.5)).toBe(true);
    expect(contains(shaded, 8.5, 45.5)).toBe(true);
    expect(contains(shaded, 10.5, 46.5)).toBe(false);

    const dimmed = scrim(all, now, 'gfs');
    expect(contains(dimmed, 6.5, 45.5)).toBe(false);
    expect(contains(dimmed, 8.5, 45.5)).toBe(false);
    expect(contains(dimmed, 10.5, 46.5)).toBe(true);
    expect(heldBoxes(all, now, 'gfs')).toEqual([launchA.bounds, launchB.bounds]);
  });

  it('handles same-cycle corrections, moved packs with covered, and multi-model packs by active model', () => {
    const gfs12a = build({ buildId: 'gfs-12z-a', cycle: '2026-12-03T12:00:00.000Z', heldAt: 1 });
    const gfs12b = build({ buildId: 'gfs-12z-b', cycle: '2026-12-03T12:00:00.000Z', heldAt: 2 });
    const c1 = pack('c1', [0, 0, 1, 1], [gfs12a]);
    const c2 = pack('c2', [2, 0, 3, 1], [gfs12a]);
    const c3 = pack('c3', [4, 0, 5, 1], [gfs12b]);
    expect(contains(shade([c1, c2, c3], now), 4.5, 0.5)).toBe(false);
    expect(contains(scrim([c1, c2, c3], now, 'gfs'), 4.5, 0.5)).toBe(true);

    // Moved pack holding the served run alongside a newer run keeps its pre-move covered box undimmed.
    const gfs18 = build({ buildId: 'gfs-18z', cycle: '2026-12-03T18:00:00.000Z', heldAt: 3 });
    const moved = pack('moved', [6, 0, 7, 1], [gfs12a, gfs18], { covered: [5, 0, 6, 1], moved: false });
    const movedScrim = scrim([c1, moved], now, 'gfs');
    expect(contains(movedScrim, 5.5, 0.5)).toBe(false);
    expect(contains(movedScrim, 6.5, 0.5)).toBe(true);

    // Multi-model pack: active map model icon-eu holds its served run while gfs lags/differs.
    const icon00 = build({ model: 'icon-eu', buildId: 'icon-00z', cycle: '2026-12-03T00:00:00.000Z' });
    const launchA = pack('site:a', [6, 45, 7, 46], [gfs12a, icon00]);
    const launchB = pack('site:b', [8, 45, 9, 46], [gfs12a, icon00]);
    const mixed = pack('route', [10, 46, 11, 47], [gfs18, icon00]);
    const multi = [launchA, launchB, mixed];

    expect(contains(scrim(multi, now, 'icon-eu'), 10.5, 46.5)).toBe(false);
    expect(contains(scrim(multi, now, 'gfs'), 10.5, 46.5)).toBe(true);
    expect(contains(scrim(multi, now, null), 10.5, 46.5)).toBe(true);
    expect(contains(shade(multi, now), 10.5, 46.5)).toBe(false);
  });
});

describe('RowState', () => {
  const initial = Date.parse('2026-12-03T12:00:00.000Z');
  const sixHoursLater = initial + 6 * 3_600_000;
  const makeState = (packs: readonly Pack[]): Packs['state']['value'] => ({
    packs,
    active: null,
    pass: null,
    busy: false,
    failed: null,
    usage: null,
    quota: null,
    persisted: null
  });

  it('shows actual run age and retained badge after a 6 h clock advance with an unavailable model', () => {
    const retainedPack: Pack = {
      id: 'alps',
      name: 'Alps',
      bounds: [6, 45, 7, 46],
      detail: [],
      createdAt: initial,
      whole: true,
      map: true,
      syncedAt: initial,
      checkedAt: sixHoursLater,
      builds: [{
        model: 'gfs',
        buildId: 'gfs-12z',
        cycle: '2026-12-03T12:00:00.000Z',
        throughMs: sixHoursLater + 72 * 3_600_000,
        held: true,
        heldAt: initial,
        retained: true
      }]
    };
    const html = renderToString(<RowState pack={retainedPack} state={makeState([retainedPack])} status="whole" now={sixHoursLater} onRetry={() => {}} />);
    expect(html).toContain('Retained');
    expect(html).toContain('packs-retained');
    expect(html).toContain('data-retained');
    expect(html).toContain('12Z · 6 h ago');
    expect(html).not.toContain('just now');
  });

  it('omits the retained badge for a current synced pack and shows retained state on stopped rows', () => {
    const freshPack: Pack = {
      id: 'alps',
      name: 'Alps',
      bounds: [6, 45, 7, 46],
      detail: [],
      createdAt: initial,
      whole: true,
      map: true,
      syncedAt: sixHoursLater,
      checkedAt: sixHoursLater,
      builds: [{
        model: 'gfs',
        buildId: 'gfs-18z',
        cycle: '2026-12-03T18:00:00.000Z',
        throughMs: sixHoursLater + 72 * 3_600_000,
        held: true,
        heldAt: sixHoursLater
      }]
    };
    const freshHtml = renderToString(<RowState pack={freshPack} state={makeState([freshPack])} status="whole" now={sixHoursLater} onRetry={() => {}} />);
    expect(freshHtml).toContain('just now');
    expect(freshHtml).not.toContain('Retained');
    expect(freshHtml).not.toContain('data-retained');

    const stoppedRetained: Pack = {
      ...freshPack,
      whole: false,
      syncedAt: initial,
      builds: [{ ...freshPack.builds[0]!, cycle: '2026-12-03T12:00:00.000Z', heldAt: initial, retained: true }]
    };
    const stoppedHtml = renderToString(<RowState pack={stoppedRetained} state={makeState([stoppedRetained])} status="stopped" now={sixHoursLater} onRetry={() => {}} />);
    expect(stoppedHtml).toContain('Retained');
    expect(stoppedHtml).toContain('12Z · 6 h ago');
    expect(stoppedHtml).toContain('Retry Alps');
  });
});

describe('space check and persistence reporting', () => {
  it('accounts for map, weather, and overlapping-run headroom in hasRoom and allows unknown quota', () => {
    const size = { map: 10_000_000, weather: 20_000_000, headroom: 20_000_000 };
    // Fits with headroom (50 MB < 60 MB free).
    expect(hasRoom(size, 40_000_000, 100_000_000)).toBe(true);
    // Steady-state (30 MB) would fit in 40 MB free, but overlapping-run headroom (50 MB) does not.
    expect(hasRoom(size, 60_000_000, 100_000_000)).toBe(false);
    // Safari < 17 without storage.estimate (null usage/quota) does not block downloads.
    expect(hasRoom(size, null, null)).toBe(true);
    expect(hasRoom(null, 99_000_000, 100_000_000)).toBe(true);
  });

  it('renders storage bar and persistence status, including when usage is unavailable', () => {
    expect(renderToString(<StorageStatus usage={null} quota={null} persisted={null} failed={null} />)).toBe('');

    const persistentHtml = renderToString(<StorageStatus usage={12_000_000} quota={100_000_000} persisted={true} failed={null} />);
    expect(persistentHtml).toContain('12 MB');
    expect(persistentHtml).toContain('Persistent');
    expect(persistentHtml).toContain('data-persisted');
    expect(persistentHtml).not.toContain('data-tone="warn"');

    const temporaryHtml = renderToString(<StorageStatus usage={12_000_000} quota={100_000_000} persisted={false} failed={null} />);
    expect(temporaryHtml).toContain('12 MB');
    expect(temporaryHtml).toContain('Temporary');
    expect(temporaryHtml).toContain('data-tone="warn"');

    // Safari < 17 missing storage.estimate still surfaces persistence status without a progress bar.
    const noEstimateHtml = renderToString(<StorageStatus usage={null} quota={null} persisted={false} failed={null} />);
    expect(noEstimateHtml).toContain('Temporary');
    expect(noEstimateHtml).not.toContain('<progress');
  });
});
