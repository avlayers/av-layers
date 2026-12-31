import { describe, expect, it, vi } from 'vitest';
import { fixtureBuild } from '~tests/forecast-fixture';
import type { GeoPoint, PinnedBuild, PointSeriesContext } from '@av/client';
import { formatSitePlaceTime } from '@av/client/timezone';

const lazy = vi.hoisted(() => ({ createPointSession: vi.fn() }));
vi.mock('../lazy', () => ({ createPointSession: lazy.createPointSession }));

import { createPointFeature, type PointWind } from './point-feature';

const point: GeoPoint = { lat: 40, lon: -100 };

function expectedStamp(build: PinnedBuild, frame: string, target: GeoPoint = point): string {
  const validTime = build.manifest.frames.find(candidate => candidate.id === frame)!.validTime;
  return formatSitePlaceTime(Date.parse(validTime), target, 'stamp');
}

async function harness(initialFrames?: PinnedBuild['manifest']['frames']) {
  const build = fixtureBuild(initialFrames ? { frames: initialFrames, mapFrameCount: initialFrames.length } : {});
  let activePoint: GeoPoint = point;
  const session = {
    get current(): PointSeriesContext | null { return { build, point: activePoint }; },
    frameId: build.manifest.frames[0]!.id as string | null, pending: false,
    open: vi.fn(async (next: GeoPoint) => { activePoint = next; }),
    followMapFrame: vi.fn((id: string | null) => { if (id) session.frameId = id; }),
    formatWindTime: vi.fn((validMs: number) => formatSitePlaceTime(validMs, activePoint, 'stamp')),
    close: vi.fn(), updateSelection: vi.fn(), renderBuildDetails: vi.fn(), loadRange: vi.fn(async () => {}), suspend: vi.fn(), dispose: vi.fn()
  };
  lazy.createPointSession.mockReturnValue(session);
  const sample = vi.fn(() => ({ u: 3, v: 4, status: 'valid' }));
  let selectedFrame = build.manifest.frames[0]!.id;
  let units: 'metric' | 'imperial' = 'metric';
  let wind: PointWind | null = { build, frame: selectedFrame, sample };
  const publish = { open: vi.fn(), close: vi.fn(), status: vi.fn(), busy: vi.fn(), wind: vi.fn() };
  const onLoadFailed = vi.fn();
  let rootElement: HTMLElement | null = null;
  const feature = createPointFeature({
    root: () => rootElement,
    series: {} as never,
    getBuild: () => build,
    getSelectedFrame: () => selectedFrame,
    getUnits: () => units,
    getHorizon: () => 'day',
    getMapOffset: () => -480,
    getDisplayedFrame: () => selectedFrame,
    getWind: () => wind,
    ensureLive: () => true,
    selectFrameById: vi.fn(),
    onLoadFailed,
    publish
  });
  return {
    build, sample, publish, onLoadFailed, feature, session,
    setRoot(next: HTMLElement | null) { rootElement = next; },
    setUnits(next: 'metric' | 'imperial') { units = next; },
    setWind(next: PointWind | null) { wind = next; },
    setFrame(frameId: string) {
      selectedFrame = frameId;
      session.frameId = frameId;
      wind = { build, frame: frameId, sample };
    }
  };
}

describe('point map wind readout', () => {
  it.each(['close', 'suspend', 'dispose'] as const)('cancels a lazy point open on %s before it can start requests', async action => {
    const test = await harness();
    lazy.createPointSession.mockClear();
    const pending = test.feature.open(point);
    const importing = test.feature.pending;
    test.feature[action]();
    expect(test.feature.pending).toBe(false);
    await pending;
    expect(test.session.open).not.toHaveBeenCalled();
    expect(importing).toBe(true);
    expect(test.feature.pending).toBe(false);
    if (action === 'dispose') {
      expect(lazy.createPointSession).not.toHaveBeenCalled();
      await test.feature.open(point);
      expect(lazy.createPointSession).not.toHaveBeenCalled();
    } else {
      await test.feature.open(point);
      expect(test.session.open).toHaveBeenCalledOnce();
    }
    test.feature.dispose();
  });

  it('leaves a failed lazy open uncommitted, reports the failure, and lets the next tap retry', async () => {
    const test = await harness(), opened = vi.fn();
    lazy.createPointSession.mockImplementationOnce(() => { throw new Error('chunk unavailable'); });
    await test.feature.open(point, opened);
    expect(opened).not.toHaveBeenCalled();
    expect(test.onLoadFailed).toHaveBeenCalledOnce();
    expect(test.feature.pending).toBe(false);
    await test.feature.open(point, opened);
    expect(opened).toHaveBeenCalledOnce();
    expect(test.onLoadFailed).toHaveBeenCalledOnce();
    test.feature.dispose();
  });

  it('suppresses onLoadFailed when a failing lazy open is closed before settling', async () => {
    const test = await harness();
    lazy.createPointSession.mockImplementationOnce(() => { throw new Error('chunk unavailable'); });
    const pending = test.feature.open(point);
    test.feature.close();
    await pending;
    expect(test.onLoadFailed).not.toHaveBeenCalled();
    test.feature.dispose();
  });

  it('allows only the newest click waiting on the lazy session to open', async () => {
    const test = await harness(), next = { lat: 41, lon: -99 }, firstOpened = vi.fn(), secondOpened = vi.fn();
    const first = test.feature.open(point, firstOpened), second = test.feature.open(next, secondOpened);
    await Promise.all([first, second]);
    expect(test.session.open).toHaveBeenCalledExactlyOnceWith(next);
    expect(firstOpened).not.toHaveBeenCalled();
    expect(secondOpened).toHaveBeenCalledOnce();
    test.feature.dispose();
  });

  it('reports the open point before its forecast finishes loading', async () => {
    const test = await harness(), opened = vi.fn();
    let finish!: () => void;
    test.session.open.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    let loaded = false;
    const pending = test.feature.open(point, opened).then(() => { loaded = true; });
    await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
    expect(loaded).toBe(false);
    finish();
    await pending;
    expect(loaded).toBe(true);
    test.feature.dispose();
  });

  it('keeps the native label and sampling', async () => {
    const test = await harness();
    await test.feature.open(point);
    test.feature.syncWind();
    expect(test.publish.wind).toHaveBeenLastCalledWith(`Map wind · ${expectedStamp(test.build, 'f003')} · 18 km/h`);
    expect(test.sample).toHaveBeenCalledTimes(1);
    expect(test.sample).toHaveBeenCalledWith(point.lat, point.lon);
  });

  it('marks an overview source explicitly and withholds overview aloft from the point card', async () => {
    const test = await harness();
    const aloft = vi.fn(() => ({ mps: 5, fromDeg: 0 }));
    test.setWind({ build: test.build, frame: 'f003', sample: test.sample, aloft });
    await test.feature.open(point);
    const getAloft = lazy.createPointSession.mock.calls.at(-1)?.[0]?.getAloft;
    expect(getAloft(test.build, 'f003', point)).toEqual({ mps: 5, fromDeg: 0 });

    test.setWind({ build: test.build, frame: 'f003', overview: true, sample: test.sample, aloft });
    test.feature.syncWind();
    expect(test.publish.wind).toHaveBeenLastCalledWith(`Map wind overview · ${expectedStamp(test.build, 'f003')} · 18 km/h`);
    expect(test.sample).toHaveBeenCalledTimes(1);
    expect(getAloft(test.build, 'f003', point)).toBeUndefined();
  });

  it('labels map wind height (surface, AGL/MSL altitude in metric/imperial, TOL) and distinguishes below-terrain from no-lift', async () => {
    const test = await harness();
    const stamp = expectedStamp(test.build, 'f003');
    await test.feature.open(point);

    test.setWind({ build: test.build, frame: 'f003', height: 'surface', sample: test.sample });
    test.feature.syncWind();
    expect(test.publish.wind).toHaveBeenLastCalledWith(`Map wind (surface) · ${stamp} · 18 km/h`);

    test.setWind({ build: test.build, frame: 'f003', height: 1000, reference: 'agl', sample: test.sample });
    test.feature.syncWind();
    expect(test.publish.wind).toHaveBeenLastCalledWith(`Map wind (1,000 m AGL) · ${stamp} · 18 km/h`);

    test.setWind({ build: test.build, frame: 'f003', height: 1500, reference: 'msl', sample: test.sample });
    test.feature.syncWind();
    expect(test.publish.wind).toHaveBeenLastCalledWith(`Map wind (1,500 m MSL) · ${stamp} · 18 km/h`);

    test.setUnits('imperial');
    test.setWind({ build: test.build, frame: 'f003', height: 1000, reference: 'agl', sample: test.sample });
    test.feature.syncWind();
    expect(test.publish.wind).toHaveBeenLastCalledWith(`Map wind (3,300 ft AGL) · ${stamp} · 11 mph`);

    test.setWind({ build: test.build, frame: 'f003', height: 1500, reference: 'msl', sample: test.sample });
    test.feature.syncWind();
    expect(test.publish.wind).toHaveBeenLastCalledWith(`Map wind (4,900 ft MSL) · ${stamp} · 11 mph`);

    test.setUnits('metric');
    test.setWind({ build: test.build, frame: 'f003', height: 'lift', sample: test.sample });
    test.feature.syncWind();
    expect(test.publish.wind).toHaveBeenLastCalledWith(`Map wind (TOL) · ${stamp} · 18 km/h`);

    test.setWind({ build: test.build, frame: 'f003', height: 'surface', overview: true, sample: test.sample });
    test.feature.syncWind();
    expect(test.publish.wind).toHaveBeenLastCalledWith(`Map wind overview (surface) · ${stamp} · 18 km/h`);

    test.setWind({ build: test.build, frame: 'f003', height: 1000, reference: 'agl', sample: () => ({ u: null, v: null, status: 'no-lift' }) });
    test.feature.syncWind();
    expect(test.publish.wind).toHaveBeenLastCalledWith(`Map wind (1,000 m AGL) · ${stamp} · Below terrain`);

    test.setWind({ build: test.build, frame: 'f003', height: 'lift', sample: () => ({ u: null, v: null, status: 'no-lift' }) });
    test.feature.syncWind();
    expect(test.publish.wind).toHaveBeenLastCalledWith(`Map wind (TOL) · ${stamp} · No lift`);

    // No lift reads surface wind, labelled as such.
    test.setWind({ build: test.build, frame: 'f003', height: 'lift', sample: () => ({ ...test.sample(), surface: true }) });
    test.feature.syncWind();
    expect(test.publish.wind).toHaveBeenLastCalledWith(`Map wind (TOL→surface) · ${stamp} · 18 km/h`);
    test.feature.dispose();
  });

  it('resolves civil site time across Yerevan, Virginia, Madrid, Boise, DST transitions, half-hour zones, point switches, and offshore UTC fallback', async () => {
    const frames = ['2026-07-15T12', '2026-11-01T05', '2026-11-01T06', '2026-03-08T06', '2026-03-08T07'].map((hour, index) => {
      const end = Date.parse(`${hour}:00:00.000Z`);
      return { id: `f00${index + 1}`, validTime: new Date(end).toISOString(), intervalStart: new Date(end - 3_600_000).toISOString(), intervalEnd: new Date(end).toISOString() };
    });
    const test = await harness(frames);
    const sites: ReadonlyArray<readonly [GeoPoint, string]> = [
      [{ lat: 40.179, lon: 44.499 }, 'Jul 15, 16:00 (12:00 UTC)'],
      [{ lat: 38.8473, lon: -78.4121 }, 'Jul 15, 08:00 (12:00 UTC)'],
      [{ lat: 40.4168, lon: -3.7038 }, 'Jul 15, 14:00 (12:00 UTC)'],
      [{ lat: 43.615, lon: -116.202 }, 'Jul 15, 06:00 (12:00 UTC)'],
      [{ lat: 47.56, lon: -52.71 }, 'Jul 15, 09:30 (12:00 UTC)'],
      [{ lat: 30.0, lon: -40.0 }, 'Jul 15, 12:00 UTC (UTC fallback)'],
    ];
    for (const [site, expected] of sites) {
      await test.feature.open(site);
      test.setFrame('f001');
      test.feature.syncWind();
      expect(test.publish.wind).toHaveBeenLastCalledWith(`Map wind · ${expected} · 18 km/h`);
    }

    // US fall-back (Nov 1, 2026) and spring jump (Mar 8, 2026) at New York / Virginia
    await test.feature.open({ lat: 38.8473, lon: -78.4121 });
    for (const [frame, expected] of [
      ['f002', 'Nov 1, 01:00 (05:00 UTC)'], ['f003', 'Nov 1, 01:00 (06:00 UTC)'], ['f004', 'Mar 8, 01:00 (06:00 UTC)'], ['f005', 'Mar 8, 03:00 (07:00 UTC)']
    ]) {
      test.setFrame(frame!);
      test.feature.syncWind();
      expect(test.publish.wind).toHaveBeenLastCalledWith(`Map wind · ${expected} · 18 km/h`);
    }
    test.feature.dispose();
  });

  it('blanks mismatched frame, build, and cleared source without sampling', async () => {
    const test = await harness();
    await test.feature.open(point);
    test.sample.mockClear();

    const other = fixtureBuild({ buildId: '20261030T000000Z-00000000-0000-4000-8000-000000000001' });
    for (const wind of [{ build: test.build, frame: 'f006', sample: test.sample }, { build: other, frame: 'f003', sample: test.sample }, null]) {
      test.setWind(wind);
      test.feature.syncWind();
      expect(test.publish.wind).toHaveBeenLastCalledWith('');
    }
    expect(test.sample).not.toHaveBeenCalled();
  });

  it('delegates followMapFrame to the session without calling session.updateSelection directly', async () => {
    const test = await harness();
    await test.feature.open(point);
    test.session.followMapFrame.mockClear();
    test.session.updateSelection.mockClear();
    test.publish.wind.mockClear();
    test.setWind({ build: test.build, frame: 'f006', sample: test.sample });

    test.feature.followMapFrame('f006');

    expect(test.session.followMapFrame).toHaveBeenCalledExactlyOnceWith('f006');
    expect(test.session.updateSelection).not.toHaveBeenCalled();
    expect(test.publish.wind).toHaveBeenLastCalledWith(`Map wind · ${expectedStamp(test.build, 'f006')} · 18 km/h`);
    test.feature.dispose();
  });
});
