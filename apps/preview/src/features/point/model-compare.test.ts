import { afterEach, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { assessHour, ForecastClient, type HourAssessment, type ModelDaysRow, type ModelHourSample, type PinnedBuild } from '@av/client';
import { starHour } from '~tests/hour-fixture';

const calls: { onRows?: (rows: readonly ModelDaysRow[]) => void }[] = [];
vi.mock('@av/client', async original => ({
  ...await original<typeof import('@av/client')>(),
  compareModelDays: vi.fn(async (_api: unknown, options: { onRows?: (rows: readonly ModelDaysRow[]) => void }) => { calls.push(options); })
}));
const { createModelComparison } = await import('./model-compare');

afterEach(() => { vi.useRealTimers(); calls.length = 0; });

const client = () => new ForecastClient({ baseUrl: 'https://forecast.test' });
const MIN = 60_000, DAY = '2026-12-13';
const buildWithStarMethod = (methodId: string): PinnedBuild => ({
  manifest: { descriptors: { layers: { 'star-rating': { methodId } } } }
} as unknown as PinnedBuild);
const v9Build = buildWithStarMethod('native-star-rating-v9');
const v7Build = buildWithStarMethod('native-star-rating-v7');
const cleanLayers = { 'wind-gust-10m': 5, 'precip-rate': 0, 'cape-jkg': 100, 'storm-level': 0 };
const cleanAssessment = () => assessHour(starHour(4, 'climb', 0, cleanLayers), v9Build);
const peak = (
  climbMps: number,
  assessment?: HourAssessment,
  overrides?: Partial<{ liftTopMslM: number | null; windSpeedMps: number | null; windDirectionDeg: number | null; noLift: boolean }>
) => ({
  climbMps, climbAt: '2026-12-13T13:00:00Z', liftTopMslM: 2000, cloudBase: false, noLift: false, windSpeedMps: 3, windDirectionDeg: 270,
  ...(assessment ? { assessment } : {}),
  ...overrides
});
const hourSample = (
  validTime: string,
  climbMps: number,
  windSpeedMps = 4,
  assessment?: HourAssessment,
  overrides?: Partial<{ liftTopMslM: number | null; windDirectionDeg: number | null; noLift: boolean }>
): ModelHourSample => ({
  validTime, climbMps, liftTopMslM: 2200, cloudBase: false, noLift: false, windSpeedMps, windDirectionDeg: 270,
  ...(assessment ? { assessment } : {}),
  ...overrides
});
const ready = (
  model: 'icon-eu' | 'gfs' | 'icon' | 'rrfs' | 'av-wrf' | 'wrf-va-1km' | 'wrf-nz-alps-1p5km',
  climbMps: number,
  expiresAtMs: number,
  assessment?: HourAssessment,
  extra?: {
    cycle?: string;
    forcingModel?: string;
    forcingCycle?: string;
    hours?: Record<string, ModelHourSample>;
    peakOverrides?: Partial<{ liftTopMslM: number | null; windSpeedMps: number | null; windDirectionDeg: number | null; noLift: boolean }>;
  }
): ModelDaysRow => ({
  model, label: model, spacingM: 7000, state: 'ready',
  build: {
    manifest: {
      model, buildId: model,
      cycle: extra?.cycle ?? '2026-12-13T00:00:00Z',
      source: {
        ...(extra?.forcingModel ? { forcingModel: extra.forcingModel } : {}),
        ...(extra?.forcingCycle ? { forcingCycle: extra.forcingCycle } : {})
      }
    },
    expiresAtMs
  } as unknown as PinnedBuild,
  days: { [DAY]: peak(climbMps, assessment, extra?.peakOverrides) },
  ...(extra?.hours ? { hours: extra.hours } : {})
});

it('stops comparing a run once it expires, and refetches without blanking the live rows', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const comparison = createModelComparison({
    api: client(), point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => 'metric', currentModel: () => 'gfs', selectModel: () => {}
  });
  comparison.show(host, [DAY], 'UTC');
  // ICON-EU has the stronger climb but its run expires in 10 minutes.
  const clean = cleanAssessment();
  const partial = ready('gfs', 2, 600 * MIN, clean);
  if (partial.state === 'ready') Object.assign(partial.days[DAY]!, { partial: { received: 2, expected: 9 } });
  calls[0]!.onRows!([ready('icon-eu', 3, 10 * MIN, clean), partial]);
  expect(host.querySelector('[data-partial] [aria-label="2/9 frames"]')?.textContent).toBe('2/9');
  const row = (model: string) => host.querySelector(`tr[data-model="${model}"]`)!;
  expect(row('icon-eu').querySelector('[data-best]')).not.toBeNull();
  vi.advanceTimersByTime(11 * MIN);
  expect(row('icon-eu').getAttribute('data-state')).toBe('unavailable');
  // The same view shown again reads the expired model afresh; the live row stays drawn meanwhile.
  comparison.show(host, [DAY], 'UTC');
  expect(calls).toHaveLength(2);
  calls[1]!.onRows!([{ model: 'icon-eu', label: 'icon-eu', spacingM: 7000, state: 'loading' }, { model: 'gfs', label: 'gfs', spacingM: 25_000, state: 'loading' }]);
  expect(row('gfs').getAttribute('data-state')).toBe('ready');
  expect(row('icon-eu').getAttribute('data-state')).toBe('loading');
  // Nothing expired since: showing again only redraws.
  comparison.show(host, [DAY], 'UTC');
  expect(calls).toHaveLength(2);
  comparison.close();
});

it('hides a withdrawn comparison even when a late sample arrives', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const api = client(), gfs = ready('gfs', 2, 600 * MIN, cleanAssessment());
  const listen = api.rollbacks.onWithdrawal.bind(api.rollbacks);
  const subscribe = vi.spyOn(api.rollbacks, 'onWithdrawal').mockImplementation(fn => vi.fn(listen(fn)));
  const comparison = createModelComparison({
    api, point: () => ({ lat: 46, lon: 7 }), builds: () => gfs.state === 'ready' ? [gfs.build] : [], units: () => 'metric', currentModel: () => 'gfs', selectModel: () => {}
  });
  comparison.show(host, [DAY], 'UTC');
  const publish = () => calls[0]!.onRows!([
    ready('icon-eu', 3, 10 * MIN, cleanAssessment()), gfs, ready('icon', 1, 600 * MIN, cleanAssessment())
  ]);
  const best = () => host.querySelector('[data-best]')?.closest('tr')?.dataset.model;
  publish();
  expect(best()).toBe('icon-eu');
  api.rollbacks.observe({ model: 'icon-eu', latestBuildId: 'restored', rolledBackFrom: ['icon-eu', 'gfs'] }, 0);
  expect(best()).toBe('gfs');
  comparison.refresh();
  expect(subscribe).toHaveBeenCalledOnce();
  publish();
  expect(host.querySelector('tr[data-model="icon-eu"]')?.getAttribute('data-state')).toBe('unavailable');
  expect(best()).toBe('gfs');
  expect(calls).toHaveLength(1);
  comparison.close();
  expect(subscribe.mock.results[0]!.value).toHaveBeenCalledOnce();
});

it('never assigns data-best to a thunderstorm peak and renders a hazard indicator beside it', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const comparison = createModelComparison({
    api: client(), point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => 'metric', currentModel: () => 'gfs', selectModel: () => {}
  });
  comparison.show(host, [DAY], 'UTC');
  const storm = assessHour(starHour('hazard', 'storm', 0, { ...cleanLayers, 'storm-level': 3 }), v9Build);
  const clean = cleanAssessment();
  calls[0]!.onRows!([ready('icon-eu', 3.5, 600 * MIN, storm), ready('gfs', 2.2, 600 * MIN, clean)]);
  const row = (model: string) => host.querySelector(`tr[data-model="${model}"]`)!;

  // Thunderstorm peak (3.5 m/s, storm-level = 3) must NOT get data-best and MUST show hazard indicator.
  expect(row('icon-eu').querySelector('[data-best]')).toBeNull();
  const badge = row('icon-eu').querySelector<HTMLElement>('.model-compare-climb .model-compare-hazard[data-hazard]');
  expect(badge).not.toBeNull();
  expect(badge!.getAttribute('aria-label')).toBe('Storm, model lightning');
  expect(badge!.querySelector('svg')).not.toBeNull();

  // Clean 2.2 m/s 4★ model MUST win data-best and have no hazard indicator.
  expect(row('gfs').querySelector('[data-best]')).not.toBeNull();
  expect(row('gfs').querySelector('.model-compare-hazard')).toBeNull();

  // If every model is a hazard, neither receives data-best.
  const gale = assessHour(starHour('hazard', 'gusts'), null);
  calls[0]!.onRows!([ready('icon-eu', 3.5, 600 * MIN, storm), ready('gfs', 2.2, 600 * MIN, gale)]);
  expect(row('icon-eu').querySelector('[data-best]')).toBeNull();
  expect(row('gfs').querySelector('[data-best]')).toBeNull();
  expect(row('gfs').querySelector('.model-compare-hazard')?.getAttribute('aria-label')).toBe('Gusts');

  comparison.close();
});

it('defaults to Selected Hour across day and night, toggles to Daily Peak with 0 extra fetches, leaves 3-hourly off-hours blank, and labels BL mean wind (#488)', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  let selectedIso: string | null = '2026-12-13T13:00:00Z'; // 14:00 CET (Europe/Zurich, UTC+1) -> inside 09–18 local
  const comparison = createModelComparison({
    api: client(), point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => 'metric',
    currentModel: () => 'gfs', selectModel: () => {}, selectedValidTime: () => selectedIso
  });
  comparison.show(host, [DAY], 'Europe/Zurich');
  expect(calls).toHaveLength(1);
  // GFS is hourly (has 12Z and 13Z); ICON-EU is 3-hourly tail (has 12Z and 15Z, no 13Z).
  const clean = cleanAssessment();
  calls[0]!.onRows!([
    ready('icon-eu', 3.0, 600 * MIN, clean, {
      hours: {
        '2026-12-13T12:00:00.000Z': hourSample('2026-12-13T12:00:00.000Z', 2.6, 5, clean),
        '2026-12-13T15:00:00.000Z': hourSample('2026-12-13T15:00:00.000Z', 1.9, 8, clean)
      }
    }),
    ready('gfs', 2.0, 600 * MIN, clean, {
      hours: {
        '2026-12-13T12:00:00.000Z': hourSample('2026-12-13T12:00:00.000Z', 1.8, 3, clean),
        '2026-12-13T13:00:00.000Z': hourSample('2026-12-13T13:00:00.000Z', 2.1, 6, clean)
      }
    })
  ]);
  const modeBtn = (mode: 'hour' | 'peak') => host.querySelector<HTMLButtonElement>(`button.model-compare-mode[data-mode="${mode}"]`)!;
  const cell = (model: string) => host.querySelector<HTMLElement>(`tr[data-model="${model}"] td.model-compare-day`)!;

  // Opens on Selected Hour when within 09–18 local.
  expect(modeBtn('hour').getAttribute('aria-pressed')).toBe('true');
  expect(modeBtn('peak').getAttribute('aria-pressed')).toBe('false');
  // 13Z is present on GFS and blank (—) on 3-hourly ICON-EU.
  expect(cell('gfs').textContent).toContain('2.1');
  expect(cell('icon-eu').textContent).toBe('—');
  // Footer explicitly labels BL mean wind and the selected local clock (14:00 CET).
  expect(host.querySelector('.model-compare-note')!.textContent).toContain('BL mean');
  expect(host.querySelector('.model-compare-note')!.textContent).toContain('14:00');

  // 1-tap toggle to Daily Peak triggers 0 extra fetches and shows ICON-EU's 3.0 m/s peak with data-best.
  modeBtn('peak').click();
  expect(calls).toHaveLength(1);
  expect(modeBtn('peak').getAttribute('aria-pressed')).toBe('true');
  expect(cell('icon-eu').textContent).toContain('3.0');
  expect(cell('icon-eu').hasAttribute('data-best')).toBe(true);
  expect(host.querySelector('.model-compare-note')!.textContent).toContain('BL mean');

  // Toggle back to Selected Hour and switch to 12Z (expressed with +01:00 offset) -> exact UTC match for both models, 0 extra fetches.
  modeBtn('hour').click();
  selectedIso = '2026-12-13T13:00:00+01:00';
  comparison.refresh();
  expect(calls).toHaveLength(1);
  expect(cell('icon-eu').textContent).toContain('2.6');
  expect(cell('icon-eu').hasAttribute('data-best')).toBe(true);
  expect(cell('gfs').textContent).toContain('1.8');

  // Night hour (02:00 CET = 01:00Z) keeps the selected exact instant and leaves off-step models blank.
  comparison.close();
  selectedIso = '2026-12-13T01:00:00Z';
  comparison.show(host, [DAY], 'Europe/Zurich');
  calls[1]!.onRows!([ready('icon-eu', 3.0, 600 * MIN), ready('gfs', 2.0, 600 * MIN)]);
  expect(modeBtn('hour').getAttribute('aria-pressed')).toBe('true');
  expect(modeBtn('hour').disabled).toBe(false);
  expect(cell('icon-eu').textContent).toBe('—');

  comparison.close();
});

it('groups and annotates nested WRF rows with parent forcing lineage (#488)', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const comparison = createModelComparison({
    api: client(), point: () => ({ lat: 40.2, lon: 44.5 }), builds: () => [], units: () => 'metric',
    currentModel: () => 'gfs', selectModel: () => {}
  });
  comparison.show(host, [DAY], 'UTC');
  calls[0]!.onRows!([
    ready('gfs', 2.0, 600 * MIN),
    ready('icon-eu', 2.4, 600 * MIN),
    ready('av-wrf', 2.7, 600 * MIN, undefined, { cycle: '2026-12-14T00:00:00Z', forcingCycle: '2026-12-13T18:00:00Z' }),
    ready('rrfs', 2.1, 600 * MIN),
    ready('wrf-va-1km', 2.3, 600 * MIN, undefined, { cycle: '2026-12-14T12:00:00Z', forcingCycle: '2026-12-14T06:00:00Z' }),
    ready('icon', 1.9, 600 * MIN),
    ready('wrf-nz-alps-1p5km', 2.5, 600 * MIN, undefined, { cycle: '2026-12-14T12:00:00Z', forcingCycle: '2026-12-14T06:00:00Z' })
  ]);
  const lineageOf = (model: string) => host.querySelector(`tr[data-model="${model}"] .model-compare-lineage`)?.textContent;
  const forcedBy = (model: string) => host.querySelector(`tr[data-model="${model}"]`)?.getAttribute('data-forced-by');

  expect(forcedBy('av-wrf')).toBe('icon-eu');
  expect(lineageOf('av-wrf')).toBe('forced by ICON-EU 18Z');
  expect(forcedBy('wrf-va-1km')).toBe('rrfs');
  expect(lineageOf('wrf-va-1km')).toBe('forced by RRFS 06Z');
  expect(forcedBy('wrf-nz-alps-1p5km')).toBe('icon');
  expect(lineageOf('wrf-nz-alps-1p5km')).toBe('forced by ICON 06Z');
  expect(forcedBy('gfs')).toBeNull();
  expect(lineageOf('gfs')).toBeUndefined();

  // Nested rows sit directly beneath their parent forcing model.
  const order = [...host.querySelectorAll('tbody tr')].map(tr => tr.getAttribute('data-model'));
  expect(order.indexOf('av-wrf')).toBe(order.indexOf('icon-eu') + 1);
  expect(order.indexOf('wrf-va-1km')).toBe(order.indexOf('rrfs') + 1);
  expect(order.indexOf('wrf-nz-alps-1p5km')).toBe(order.indexOf('icon') + 1);

  comparison.close();
});

it('displays raw climbs on unassessed and incomplete rows but only highlights a completely assessed winner (#561)', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const comparison = createModelComparison({
    api: client(), point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => 'metric', currentModel: () => 'gfs', selectModel: () => {}
  });
  comparison.show(host, [DAY], 'UTC');
  const clean = cleanAssessment();
  const incomplete: HourAssessment = { ...clean, missing: ['storm'] };
  calls[0]!.onRows!([
    ready('icon-eu', 3.0, 600 * MIN),
    ready('icon', 2.8, 600 * MIN, incomplete),
    ready('gfs', 2.0, 600 * MIN, clean)
  ]);
  const cell = (model: string) => host.querySelector<HTMLElement>(`tr[data-model="${model}"] td.model-compare-day`)!;

  // All three rows display their raw climb values.
  expect(cell('icon-eu').textContent).toContain('3.0');
  expect(cell('icon').textContent).toContain('2.8');
  expect(cell('gfs').textContent).toContain('2.0');

  // Only the completely assessed, non-hazard row receives data-best.
  expect(cell('icon-eu').hasAttribute('data-best')).toBe(false);
  expect(cell('icon').hasAttribute('data-best')).toBe(false);
  expect(cell('gfs').hasAttribute('data-best')).toBe(true);

  // Without any cleanly checked row, none receives data-best.
  calls[0]!.onRows!([ready('icon-eu', 3.0, 600 * MIN), ready('icon', 2.8, 600 * MIN, incomplete)]);
  expect(cell('icon-eu').hasAttribute('data-best')).toBe(false);
  expect(cell('icon').hasAttribute('data-best')).toBe(false);

  comparison.close();
});

it('rejects unread/missing hazard inputs, v7 windChecks, hazard-data-missing, night, and 0★ rows from data-best while keeping raw values visible (#690)', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const comparison = createModelComparison({
    api: client(), point: () => ({ lat: -44.7, lon: 169.15 }), builds: () => [], units: () => 'metric', currentModel: () => 'icon', selectModel: () => {}
  });
  comparison.show(host, [DAY], 'UTC');
  const cell = (model: string) => host.querySelector<HTMLElement>(`tr[data-model="${model}"] td.model-compare-day`)!;

  const cleanV9 = cleanAssessment();
  // Wanaka replay: retained v7 ICON (1.190 m/s, windChecks: unknown) vs checked v9 WRF-NZ (0.996 m/s, windChecks: read).
  const iconV7 = assessHour(starHour(4, 'climb', 0, cleanLayers), v7Build);
  calls[0]!.onRows!([
    ready('icon', 1.19, 600 * MIN, iconV7),
    ready('wrf-nz-alps-1p5km', 0.996, 600 * MIN, cleanV9)
  ]);
  expect(cell('icon').textContent).toContain('1.2');
  expect(cell('icon').textContent).toContain('top 2,000 m');
  expect(cell('icon').hasAttribute('data-best')).toBe(false);
  // ICON and its WRF child count as one family.
  expect(cell('wrf-nz-alps-1p5km').hasAttribute('data-best')).toBe(false);
  calls[0]!.onRows!([
    ready('icon', 1.19, 600 * MIN, iconV7),
    ready('wrf-nz-alps-1p5km', 0.996, 600 * MIN, cleanV9),
    ready('gfs', 0.8, 600 * MIN, cleanV9)
  ]);
  expect(cell('wrf-nz-alps-1p5km').hasAttribute('data-best')).toBe(true);

  // Missing or unread gust, precip, cape, storm-level, hazard-data-missing (3★), night (sunsetAlps 1.37 m/s), and 0★ rows all lose to a checked v9 daytime row.
  const contenders: readonly HourAssessment[] = [
    assessHour(starHour(4, 'climb', 0, { ...cleanLayers, 'wind-gust-10m': null }), v9Build),
    assessHour(starHour(4, 'climb', 0, { 'precip-rate': 0, 'cape-jkg': 100, 'storm-level': 0 }), v9Build),
    assessHour(starHour(4, 'climb', 0, { ...cleanLayers, 'precip-rate': null }), v9Build),
    assessHour(starHour(4, 'climb', 0, { 'wind-gust-10m': 5, 'cape-jkg': 100, 'storm-level': 0 }), v9Build),
    assessHour(starHour(4, 'climb', 0, { ...cleanLayers, 'cape-jkg': null }), v9Build),
    assessHour(starHour(4, 'climb', 0, { 'wind-gust-10m': 5, 'precip-rate': 0, 'storm-level': 0 }), v9Build),
    assessHour(starHour(4, 'climb', 0, { ...cleanLayers, 'storm-level': null }), v9Build),
    assessHour(starHour(4, 'climb', 0, { 'wind-gust-10m': 5, 'precip-rate': 0, 'cape-jkg': 100 }), v9Build),
    assessHour(starHour(3, 'hazard-data-missing', 0, cleanLayers), v9Build),
    assessHour(starHour(0, 'night', 0, cleanLayers), v9Build),
    assessHour(starHour(0, 'climb', 0, cleanLayers), v9Build)
  ];
  for (const contender of contenders) {
    calls[0]!.onRows!([
      ready('icon-eu', 1.37, 600 * MIN, contender),
      ready('gfs', 1.0, 600 * MIN, cleanV9)
    ]);
    expect(cell('icon-eu').textContent).toContain('1.4');
    expect(cell('icon-eu').hasAttribute('data-best')).toBe(false);
    expect(cell('gfs').hasAttribute('data-best')).toBe(true);
  }

  // When no row qualifies for data-best, raw climbs, ceilings, and wind still render.
  const night = assessHour(starHour(0, 'night', 0, cleanLayers), v9Build);
  calls[0]!.onRows!([
    ready('icon-eu', 1.37, 600 * MIN, night),
    ready('gfs', 1.19, 600 * MIN, iconV7)
  ]);
  expect(cell('icon-eu').textContent).toContain('1.4');
  expect(cell('gfs').textContent).toContain('1.2');
  expect(cell('icon-eu').hasAttribute('data-best')).toBe(false);
  expect(cell('gfs').hasAttribute('data-best')).toBe(false);

  comparison.close();
});

it('stays quiet when models agree cleanly (#612)', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const iso = '2026-12-13T13:00:00.000Z';
  const comparison = createModelComparison({
    api: client(), point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => 'metric',
    currentModel: () => 'gfs', selectModel: () => {}, selectedValidTime: () => iso
  });
  comparison.show(host, [DAY], 'UTC');
  const a1 = assessHour(starHour(3, 'climb', 0, { ...cleanLayers, 'wind-gust-10m': 20 / 3.6 }), v9Build);
  const a2 = assessHour(starHour(3.5, 'climb', 0, { ...cleanLayers, 'wind-gust-10m': 24 / 3.6 }), v9Build);
  calls[0]!.onRows!([
    ready('icon-eu', 2.2, 600 * MIN, a1, { hours: { [iso]: hourSample(iso, 2.2, 5, a1, { liftTopMslM: 2100, windDirectionDeg: 270 }) } }),
    ready('gfs', 2.0, 600 * MIN, a2, { hours: { [iso]: hourSample(iso, 2.0, 5, a2, { liftTopMslM: 2250, windDirectionDeg: 285 }) } })
  ]);
  expect(host.querySelector('.model-compare-summary')).toBeNull();
  comparison.close();
});

it('leads with Hazard split (1½★–Haz), deduplicates parent/child forcing families, and preserves nested gust spread (#612)', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const iso = '2026-12-13T00:00:00.000Z';
  const comparison = createModelComparison({
    api: client(), point: () => ({ lat: -44.7, lon: 169.16 }), builds: () => [], units: () => 'metric',
    currentModel: () => 'gfs', selectModel: () => {}, selectedValidTime: () => iso
  });
  comparison.show(host, [DAY], 'UTC');
  // Wānaka fixture: GFS 29 km/h gust (1½★) vs nested WRF-NZ forced by GFS 49 km/h gust hazard.
  const gfsRated = assessHour(starHour(1.5, 'climb', 0, { ...cleanLayers, 'wind-gust-10m': 29 / 3.6 }), v9Build);
  const wrfHazard = assessHour(starHour('hazard', 'gusts', 0, { ...cleanLayers, 'wind-gust-10m': 49 / 3.6 }), v9Build);
  calls[0]!.onRows!([
    ready('gfs', 1.4, 600 * MIN, gfsRated, { hours: { [iso]: hourSample(iso, 1.4, 5, gfsRated) } }),
    ready('wrf-nz-alps-1p5km', 1.6, 600 * MIN, wrfHazard, {
      forcingModel: 'gfs',
      hours: { [iso]: hourSample(iso, 1.6, 8, wrfHazard) }
    })
  ]);
  const summary = host.querySelector<HTMLElement>('.model-compare-summary')!;
  expect(summary).not.toBeNull();
  expect(summary.dataset.severity).toBe('hazard');
  expect(summary.querySelector('.model-compare-badge')?.textContent).toBe('Hazard split');
  // Parent GFS + child WRF-NZ deduplicate to 1 family, while physical spread still includes WRF-NZ's 49 km/h gust.
  expect(summary.querySelector('.model-compare-meta')?.textContent).toBe('1½★–Haz · 1 family');
  expect(summary.querySelector('.model-compare-info')?.textContent).toBe('ⓘ');
  const spreads = [...summary.querySelectorAll('.model-compare-spread')].map(node => node.textContent);
  expect(spreads).toEqual(['Gusts 29–49 km/h']);
  // Header sits directly above the comparison table.
  const bodyChildren = [...host.querySelector('.model-compare-body')!.children];
  expect(bodyChildren.indexOf(summary)).toBeLessThan(bodyChildren.indexOf(host.querySelector('.model-compare-table')!));
  comparison.close();
});

it('shows Split with gust, direction, and min-top spreads (Δ >= 300 m) across families and respects units (#612)', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  let units: 'metric' | 'imperial' = 'metric';
  const comparison = createModelComparison({
    api: client(), point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => units,
    currentModel: () => 'gfs', selectModel: () => {}
  });
  comparison.show(host, [DAY], 'UTC');
  const a1 = assessHour(starHour(3, 'climb', 0, { ...cleanLayers, 'wind-gust-10m': 18 / 3.6 }), v9Build);
  const a2 = assessHour(starHour(3, 'climb', 0, { ...cleanLayers, 'wind-gust-10m': 32 / 3.6 }), v9Build);
  calls[0]!.onRows!([
    ready('icon-eu', 2.2, 600 * MIN, a1, { peakOverrides: { liftTopMslM: 2400, windSpeedMps: 5, windDirectionDeg: 270 } }),
    ready('gfs', 2.0, 600 * MIN, a2, { peakOverrides: { liftTopMslM: 1900, windSpeedMps: 6, windDirectionDeg: 0 } })
  ]);
  const summary = () => host.querySelector<HTMLElement>('.model-compare-summary')!;
  expect(summary().dataset.severity).toBe('split');
  expect(summary().querySelector('.model-compare-badge')?.textContent).toBe('Split');
  expect(summary().querySelector('.model-compare-meta')?.textContent).toBe('2 families');
  expect([...summary().querySelectorAll('.model-compare-spread')].map(n => n.textContent)).toEqual([
    'Gusts 18–32 km/h', 'Dir Δ90°', 'Min top 1,900 m'
  ]);

  units = 'imperial';
  comparison.refresh();
  expect([...summary().querySelectorAll('.model-compare-spread')].map(n => n.textContent)).toEqual([
    'Gusts 12–20 mph', 'Dir Δ90°', 'Min top 6,234 ft'
  ]);
  comparison.close();
});

it('excludes calm winds (< 9 km/h) from direction spread (#612)', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const comparison = createModelComparison({
    api: client(), point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => 'metric',
    currentModel: () => 'gfs', selectModel: () => {}
  });
  comparison.show(host, [DAY], 'UTC');
  const clean = cleanAssessment();
  // 2.0 m/s = 7.2 km/h (< 9 km/h calm) from 90° vs 5.0 m/s (18 km/h) from 270° -> excluded, so quiet.
  calls[0]!.onRows!([
    ready('icon-eu', 2.2, 600 * MIN, clean, { peakOverrides: { windSpeedMps: 2.0, windDirectionDeg: 90 } }),
    ready('gfs', 2.0, 600 * MIN, clean, { peakOverrides: { windSpeedMps: 5.0, windDirectionDeg: 270 } })
  ]);
  expect(host.querySelector('.model-compare-summary')).toBeNull();

  // Adding a 3rd non-calm model at 285° still excludes the calm 90° row (spread 15° < 45° -> quiet).
  calls[0]!.onRows!([
    ready('icon-eu', 2.2, 600 * MIN, clean, { peakOverrides: { windSpeedMps: 2.0, windDirectionDeg: 90 } }),
    ready('gfs', 2.0, 600 * MIN, clean, { peakOverrides: { windSpeedMps: 5.0, windDirectionDeg: 270 } }),
    ready('icon', 2.1, 600 * MIN, clean, { peakOverrides: { windSpeedMps: 4.0, windDirectionDeg: 285 } })
  ]);
  expect(host.querySelector('.model-compare-summary')).toBeNull();
  comparison.close();
});

it('surfaces incomplete exact-hour coverage and Partial wind checks when any row has windChecks === unknown (#612)', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const iso = '2026-12-13T13:00:00.000Z';
  const comparison = createModelComparison({
    api: client(), point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => 'metric',
    currentModel: () => 'gfs', selectModel: () => {}, selectedValidTime: () => iso
  });
  comparison.show(host, [DAY], 'UTC');
  const clean = cleanAssessment();
  const v7 = assessHour(starHour(3, 'climb', 0, cleanLayers), v7Build);

  // Incomplete exact-hour coverage alone (ICON-EU is 3-hourly off-step at 13Z -> 2/3 exact).
  calls[0]!.onRows!([
    ready('icon-eu', 2.2, 600 * MIN, clean, { hours: {} }),
    ready('gfs', 2.0, 600 * MIN, clean, { hours: { [iso]: hourSample(iso, 2.0, 4, clean) } }),
    ready('icon', 2.1, 600 * MIN, clean, { hours: { [iso]: hourSample(iso, 2.1, 4, clean) } })
  ]);
  expect(host.querySelector('.model-compare-summary')?.getAttribute('data-severity')).toBe('info');
  expect(host.querySelector('.model-compare-badge')?.textContent).toBe('2/3 exact');

  // Retained v7 row (windChecks === 'unknown') with agreeing models surfaces Partial wind checks.
  calls[0]!.onRows!([
    ready('gfs', 2.0, 600 * MIN, clean, { hours: { [iso]: hourSample(iso, 2.0, 4, clean) } }),
    ready('icon', 2.1, 600 * MIN, v7, { hours: { [iso]: hourSample(iso, 2.1, 4, v7) } })
  ]);
  expect(host.querySelector('.model-compare-summary')?.getAttribute('data-severity')).toBe('info');
  expect(host.querySelector('.model-compare-badge')?.textContent).toBe('Partial wind checks');

  // Combined with a physical split and incomplete exact-hour coverage, both appear inside the ⓘ disclosure.
  calls[0]!.onRows!([
    ready('icon-eu', 2.2, 600 * MIN, clean, { hours: {} }),
    ready('gfs', 2.0, 600 * MIN, clean, { hours: { [iso]: hourSample(iso, 2.0, 5, clean, { liftTopMslM: 2500 }) } }),
    ready('icon', 2.1, 600 * MIN, v7, { hours: { [iso]: hourSample(iso, 2.1, 5, v7, { liftTopMslM: 1800 }) } })
  ]);
  expect(host.querySelector('.model-compare-summary')?.getAttribute('data-severity')).toBe('split');
  expect(host.querySelector('.model-compare-badge')?.textContent).toBe('Split');
  expect([...host.querySelectorAll('.model-compare-spread')].map(n => n.textContent)).toEqual([
    'Min top 1,800 m', '2/3 exact', 'Partial wind checks'
  ]);
  comparison.close();
});

it('handles noLift vs lift disagreement, threshold-straddling gusts, ready-only coverage denominator, and disclosure lifecycle (#612)', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const iso = '2026-12-13T13:00:00.000Z';
  let units: 'metric' | 'imperial' = 'metric';
  const comparison = createModelComparison({
    api: client(), point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => units,
    currentModel: () => 'gfs', selectModel: () => {}, selectedValidTime: () => iso
  });
  comparison.show(host, [DAY], 'UTC');
  const clean = cleanAssessment();

  // 1. Loading and unavailable rows do not inflate the exact-hour denominator.
  calls[0]!.onRows!([
    { model: 'icon-eu', label: 'icon-eu', spacingM: 7000, state: 'loading' },
    { model: 'rrfs', label: 'rrfs', spacingM: 3000, state: 'unavailable' },
    ready('gfs', 2.0, 600 * MIN, clean, { hours: { [iso]: hourSample(iso, 2.0, 4, clean) } }),
    ready('icon', 2.1, 600 * MIN, clean, { hours: { [iso]: hourSample(iso, 2.1, 4, clean) } })
  ]);
  expect(host.querySelector('.model-compare-summary')).toBeNull();

  // 2. Gusts straddling gustHazardKmh (38 vs 45 km/h, Δ = 7 < 10) surface in Hazard split disclosure.
  const safeGust = assessHour(starHour(2, 'climb', 0, { ...cleanLayers, 'wind-gust-10m': 38 / 3.6 }), v9Build);
  const hazardGust = assessHour(starHour('hazard', 'gusts', 0, { ...cleanLayers, 'wind-gust-10m': 45 / 3.6 }), v9Build);
  calls[0]!.onRows!([
    ready('gfs', 1.8, 600 * MIN, safeGust, { hours: { [iso]: hourSample(iso, 1.8, 4, safeGust) } }),
    ready('icon', 1.9, 600 * MIN, hazardGust, { hours: { [iso]: hourSample(iso, 1.9, 4, hazardGust) } })
  ]);
  const details = () => host.querySelector<HTMLDetailsElement>('details.model-compare-disclosure');
  expect(details()).not.toBeNull();
  expect(details()!.open).toBe(false);
  expect(details()!.querySelector('summary.model-compare-summary-bar')?.getAttribute('title')).toBe('Disagreement details');
  expect(details()!.querySelector('.model-compare-info')?.getAttribute('aria-hidden')).toBe('true');
  expect([...host.querySelectorAll('.model-compare-spread')].map(n => n.textContent)).toEqual(['Gusts 38–45 km/h']);

  // Disclosure open state persists across refresh() and resets on close().
  details()!.open = true;
  details()!.dispatchEvent(new window.Event('toggle') as unknown as Event);
  units = 'imperial';
  comparison.refresh();
  expect(details()!.open).toBe(true);
  units = 'metric';

  // 3. Zero-spread hazard split renders a non-interactive div bar (no <details>).
  const storm = assessHour(starHour('hazard', 'storm', 0, { ...cleanLayers, 'storm-level': 3 }), v9Build);
  calls[0]!.onRows!([
    ready('gfs', 2.0, 600 * MIN, clean, { hours: { [iso]: hourSample(iso, 2.0, 4, clean) } }),
    ready('icon', 2.1, 600 * MIN, storm, { hours: { [iso]: hourSample(iso, 2.1, 4, storm) } })
  ]);
  expect(details()).toBeNull();
  expect(host.querySelector('div.model-compare-summary-bar')).not.toBeNull();
  expect(host.querySelector('.model-compare-badge')?.textContent).toBe('Hazard split');

  // 4. noLift vs usable lift disagreement surfaces `No lift` (both 2-model and 3-model, never masked by Min top).
  calls[0]!.onRows!([
    ready('gfs', 2.0, 600 * MIN, clean, { hours: { [iso]: hourSample(iso, 2.0, 4, clean, { liftTopMslM: 2400 }) } }),
    ready('icon', 0, 600 * MIN, undefined, { hours: { [iso]: hourSample(iso, 0, 4, undefined, { liftTopMslM: null, noLift: true }) } })
  ]);
  expect(host.querySelector('.model-compare-summary')?.getAttribute('data-severity')).toBe('split');
  expect([...host.querySelectorAll('.model-compare-spread')].map(n => n.textContent)).toEqual(['No lift']);

  calls[0]!.onRows!([
    ready('gfs', 2.0, 600 * MIN, clean, { hours: { [iso]: hourSample(iso, 2.0, 4, clean, { liftTopMslM: 2400 }) } }),
    ready('icon-eu', 1.8, 600 * MIN, clean, { hours: { [iso]: hourSample(iso, 1.8, 4, clean, { liftTopMslM: 1800 }) } }),
    ready('icon', 0, 600 * MIN, undefined, { hours: { [iso]: hourSample(iso, 0, 4, undefined, { liftTopMslM: null, noLift: true }) } })
  ]);
  expect([...host.querySelectorAll('.model-compare-spread')].map(n => n.textContent)).toEqual(['No lift']);

  // close() resets disclosureOpen so reopening starts collapsed.
  comparison.close();
  comparison.show(host, [DAY], 'UTC');
  calls[1]!.onRows!([
    ready('gfs', 1.8, 600 * MIN, safeGust, { hours: { [iso]: hourSample(iso, 1.8, 4, safeGust) } }),
    ready('icon', 1.9, 600 * MIN, hazardGust, { hours: { [iso]: hourSample(iso, 1.9, 4, hazardGust) } })
  ]);
  expect(details()!.open).toBe(false);
  comparison.close();
});

it('reports Hazard split and renders the day hazard badge in peak mode when a clean peak shares a day with a hazard (#935)', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const noonIso = '2026-12-13T12:00:00.000Z';
  const comparison = createModelComparison({
    api: client(), point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => 'metric',
    currentModel: () => 'gfs', selectModel: () => {}, selectedValidTime: () => noonIso
  });
  comparison.show(host, [DAY], 'UTC');
  const clean3 = assessHour(starHour(3, 'climb', 0, cleanLayers), v9Build);
  const clean4 = assessHour(starHour(4, 'climb', 0, cleanLayers), v9Build);
  const stormNearby = assessHour(starHour('hazard', 'storm-nearby', 0, cleanLayers), v9Build);
  const gfsRow = ready('gfs', 2.5, 600 * MIN, clean3, {
    hours: { [noonIso]: hourSample(noonIso, 2.5, 4, clean3) }
  });
  if (gfsRow.state === 'ready') {
    Object.assign(gfsRow.days[DAY]!, { dayHazard: { at: '2026-12-13T14:00:00.000Z', assessment: stormNearby } });
  }
  const iconRow = ready('icon-eu', 2.0, 600 * MIN, clean4, {
    hours: { [noonIso]: hourSample(noonIso, 2.0, 4, clean4) }
  });
  calls[0]!.onRows!([gfsRow, iconRow]);

  // Selected Hour (12Z): both models are clean at 12Z -> stays quiet with no hazard badge.
  expect(host.querySelector('.model-compare-summary')).toBeNull();
  expect(host.querySelector('tr[data-model="gfs"] .model-compare-hazard')).toBeNull();

  // Switch to Daily Peak: GFS carries the 14Z storm-nearby dayHazard -> Hazard split + badge, while clean peak still wins data-best.
  host.querySelector<HTMLButtonElement>('button.model-compare-mode[data-mode="peak"]')!.click();
  const summary = host.querySelector<HTMLElement>('.model-compare-summary')!;
  expect(summary).not.toBeNull();
  expect(summary.dataset.severity).toBe('hazard');
  expect(summary.querySelector('.model-compare-badge')?.textContent).toBe('Hazard split');
  expect(summary.querySelector('.model-compare-meta')?.textContent).toBe('4★–Haz · 2 families');

  const gfsCell = host.querySelector<HTMLElement>('tr[data-model="gfs"] td.model-compare-day')!;
  expect(gfsCell.hasAttribute('data-best')).toBe(true);
  const badge = gfsCell.querySelector<HTMLElement>('.model-compare-hazard[data-hazard]');
  expect(badge).not.toBeNull();
  expect(badge!.getAttribute('aria-label')).toBe('Storm nearby');
  expect(host.querySelector('tr[data-model="icon-eu"] .model-compare-hazard')).toBeNull();

  comparison.close();
});

it('subtracts gustWindowExcessKmh before testing gust split while displaying raw gust values (#944 SC-08)', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const iso = '2026-12-13T12:00:00.000Z';
  const comparison = createModelComparison({
    api: client(), point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => 'metric',
    currentModel: () => 'gfs', selectModel: () => {}, selectedValidTime: () => iso
  });
  comparison.show(host, [DAY], 'UTC');

  const withGustSupport = (
    row: ModelDaysRow,
    timeSupport: 'valid-time' | 'interval-maximum',
    intervalStart: string,
    intervalEnd: string
  ): ModelDaysRow => {
    if (row.state !== 'ready') return row;
    Object.assign(row.build.manifest, {
      descriptors: { layers: { 'wind-gust-10m': { timeSupport } } },
      frames: [{ id: 'f0', validTime: iso, intervalStart, intervalEnd }]
    });
    return row;
  };

  // GFS instant 22 km/h (excess 0 -> 22) vs ICON-EU 3h interval-maximum 34 km/h (excess 6 -> 28).
  // Raw delta is 12 km/h (>= 10), but normalised delta is 6 km/h (< 10) -> no false gust split.
  const gfs22 = assessHour(starHour(3, 'climb', 0, { ...cleanLayers, 'wind-gust-10m': 22 / 3.6 }), v9Build);
  const icon34 = assessHour(starHour(3, 'climb', 0, { ...cleanLayers, 'wind-gust-10m': 34 / 3.6 }), v9Build);
  calls[0]!.onRows!([
    withGustSupport(ready('gfs', 2.0, 600 * MIN, gfs22, { hours: { [iso]: hourSample(iso, 2.0, 5, gfs22) } }), 'valid-time', iso, iso),
    withGustSupport(ready('icon-eu', 2.1, 600 * MIN, icon34, { hours: { [iso]: hourSample(iso, 2.1, 5, icon34) } }), 'interval-maximum', '2026-12-13T09:00:00.000Z', iso)
  ]);
  expect(host.querySelector('.model-compare-summary')).toBeNull();

  // GFS instant 20 km/h (excess 0 -> 20) vs ICON-EU 3h interval-maximum 38 km/h (excess 6 -> 32).
  // Normalised delta is 12 km/h (>= 10) -> Split, and displayed spread keeps the raw values (20–38 km/h).
  const gfs20 = assessHour(starHour(3, 'climb', 0, { ...cleanLayers, 'wind-gust-10m': 20 / 3.6 }), v9Build);
  const icon38 = assessHour(starHour(3, 'climb', 0, { ...cleanLayers, 'wind-gust-10m': 38 / 3.6 }), v9Build);
  calls[0]!.onRows!([
    withGustSupport(ready('gfs', 2.0, 600 * MIN, gfs20, { hours: { [iso]: hourSample(iso, 2.0, 5, gfs20) } }), 'valid-time', iso, iso),
    withGustSupport(ready('icon-eu', 2.1, 600 * MIN, icon38, { hours: { [iso]: hourSample(iso, 2.1, 5, icon38) } }), 'interval-maximum', '2026-12-13T09:00:00.000Z', iso)
  ]);
  expect(host.querySelector('.model-compare-summary')?.getAttribute('data-severity')).toBe('split');
  expect([...host.querySelectorAll('.model-compare-spread')].map(n => n.textContent)).toEqual(['Gusts 20–38 km/h']);

  comparison.close();
});

it('omits the disagreement summary when the selected day is not among the shown days (#944 SC-11)', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  // Selected time is on 2026-12-15, which is not in shown days [2026-12-13].
  const selectedIso = '2026-12-15T12:00:00.000Z';
  const day0Iso = '2026-12-13T12:00:00.000Z';
  const comparison = createModelComparison({
    api: client(), point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => 'metric',
    currentModel: () => 'gfs', selectModel: () => {}, selectedValidTime: () => selectedIso
  });
  comparison.show(host, [DAY], 'UTC');
  const clean = assessHour(starHour(4, 'climb', 0, cleanLayers), v9Build);
  const storm = assessHour(starHour('hazard', 'storm', 0, { ...cleanLayers, 'storm-level': 3 }), v9Build);
  calls[0]!.onRows!([
    ready('gfs', 2.0, 600 * MIN, clean, { hours: { [day0Iso]: hourSample(day0Iso, 2.0, 4, clean) } }),
    ready('icon-eu', 2.5, 600 * MIN, storm, { hours: { [day0Iso]: hourSample(day0Iso, 2.5, 4, storm) } })
  ]);
  // Must NOT fall back to day 0's hazard split in either Selected Hour or Daily Peak mode.
  expect(host.querySelector('.model-compare-summary')).toBeNull();
  host.querySelector<HTMLButtonElement>('button.model-compare-mode[data-mode="peak"]')!.click();
  expect(host.querySelector('.model-compare-summary')).toBeNull();

  comparison.close();
});
