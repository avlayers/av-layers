import { afterEach, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { assessHour, type HourAssessment, type ModelDaysRow, type PinnedBuild } from '@av/client';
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
const ready = (model: 'icon-eu' | 'gfs', climbMps: number, expiresAtMs: number, assessment?: HourAssessment): ModelDaysRow =>
  ({ model, label: model, spacingM: 7000, state: 'ready', build: { manifest: { cycle: '2026-12-13T00:00:00Z', source: {} }, expiresAtMs } as unknown as PinnedBuild, days: { [DAY]: peak(climbMps, assessment) } });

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
  calls[0]!.onRows!([ready('icon-eu', 3, 10 * MIN), ready('gfs', 2, 600 * MIN)]);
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
