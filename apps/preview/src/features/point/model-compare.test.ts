import { afterEach, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { assessHour, type HourAssessment, type ModelDaysRow, type ModelHourSample, type PinnedBuild } from '@av/client';
import { starHour } from '../../../../../tests/hour-fixture';

const calls: { onRows?: (rows: readonly ModelDaysRow[]) => void }[] = [];
vi.mock('@av/client', async original => ({
  ...await original<typeof import('@av/client')>(),
  compareModelDays: vi.fn(async (_api: unknown, options: { onRows?: (rows: readonly ModelDaysRow[]) => void }) => { calls.push(options); })
}));
const { createModelComparison } = await import('./model-compare');

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); calls.length = 0; });

const MIN = 60_000, DAY = '2026-12-13';
const peak = (climbMps: number, assessment?: HourAssessment) =>
  ({ climbMps, climbAt: '2026-12-13T13:00:00Z', liftTopMslM: 2000, cloudBase: false, noLift: false, windSpeedMps: 3, windDirectionDeg: 270, ...(assessment ? { assessment } : {}) });
const hourSample = (validTime: string, climbMps: number, windSpeedMps = 4, assessment?: HourAssessment): ModelHourSample =>
  ({ validTime, climbMps, liftTopMslM: 2200, cloudBase: false, noLift: false, windSpeedMps, windDirectionDeg: 270, ...(assessment ? { assessment } : {}) });
const ready = (
  model: 'icon-eu' | 'gfs' | 'icon' | 'rrfs' | 'av-wrf' | 'wrf-va-1km' | 'wrf-nz-alps-1p5km',
  climbMps: number,
  expiresAtMs: number,
  assessment?: HourAssessment,
  extra?: { cycle?: string; forcingCycle?: string; hours?: Record<string, ModelHourSample> }
): ModelDaysRow => ({
  model, label: model, spacingM: 7000, state: 'ready',
  build: {
    manifest: {
      model,
      cycle: extra?.cycle ?? '2026-12-13T00:00:00Z',
      source: extra?.forcingCycle ? { forcingCycle: extra.forcingCycle } : {}
    },
    expiresAtMs
  } as unknown as PinnedBuild,
  days: { [DAY]: peak(climbMps, assessment) },
  ...(extra?.hours ? { hours: extra.hours } : {})
});

it('stops comparing a run once it expires, and refetches without blanking the live rows', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const comparison = createModelComparison({
    api: {} as never, point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => 'metric', currentModel: () => 'gfs', selectModel: () => {}
  });
  comparison.show(host, [DAY], 'UTC');
  // ICON-EU has the stronger climb but its run expires in 10 minutes.
  const clean = assessHour(starHour(4, 'climb', 0, { 'storm-level': 0 }), null);
  calls[0]!.onRows!([ready('icon-eu', 3, 10 * MIN, clean), ready('gfs', 2, 600 * MIN, clean)]);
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

it('never assigns data-best to a thunderstorm peak and renders a hazard indicator beside it', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const comparison = createModelComparison({
    api: {} as never, point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => 'metric', currentModel: () => 'gfs', selectModel: () => {}
  });
  comparison.show(host, [DAY], 'UTC');
  const storm = assessHour(starHour('hazard', 'storm', 0, { 'storm-level': 3 }), null);
  const clean = assessHour(starHour(4, 'climb', 0, { 'storm-level': 0 }), null);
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

it('defaults to Selected Hour on 09–18 local, toggles to Daily Peak with 0 extra fetches, leaves 3-hourly off-hours blank, and labels BL mean wind (#488)', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  let selectedIso: string | null = '2026-12-13T13:00:00Z'; // 14:00 CET (Europe/Zurich, UTC+1) -> inside 09–18 local
  const comparison = createModelComparison({
    api: {} as never, point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => 'metric',
    currentModel: () => 'gfs', selectModel: () => {}, selectedValidTime: () => selectedIso
  });
  comparison.show(host, [DAY], 'Europe/Zurich');
  expect(calls).toHaveLength(1);
  // GFS is hourly (has 12Z and 13Z); ICON-EU is 3-hourly tail (has 12Z and 15Z, no 13Z).
  const clean = assessHour(starHour(4, 'climb', 0, { 'storm-level': 0 }), null);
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

  // Night hour (02:00 CET = 01:00Z) auto-selects Daily Peak and disables Selected Hour.
  comparison.close();
  selectedIso = '2026-12-13T01:00:00Z';
  comparison.show(host, [DAY], 'Europe/Zurich');
  calls[1]!.onRows!([ready('icon-eu', 3.0, 600 * MIN), ready('gfs', 2.0, 600 * MIN)]);
  expect(modeBtn('peak').getAttribute('aria-pressed')).toBe('true');
  expect(modeBtn('hour').disabled).toBe(true);

  comparison.close();
});

it('groups and annotates nested WRF rows with parent forcing lineage (#488)', () => {
  vi.useFakeTimers({ now: 0 });
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const comparison = createModelComparison({
    api: {} as never, point: () => ({ lat: 40.2, lon: 44.5 }), builds: () => [], units: () => 'metric',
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
    api: {} as never, point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => 'metric', currentModel: () => 'gfs', selectModel: () => {}
  });
  comparison.show(host, [DAY], 'UTC');
  const clean = assessHour(starHour(4, 'climb', 0, { 'storm-level': 0 }), null);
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
