import { afterEach, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import type { ModelDaysRow, ModelHour, PinnedBuild } from '@av/client';

const calls: { onRows?: (rows: readonly ModelDaysRow[]) => void }[] = [];
vi.mock('@av/client', async original => ({
  ...await original<typeof import('@av/client')>(),
  compareModelDays: vi.fn(async (_api: unknown, options: { onRows?: (rows: readonly ModelDaysRow[]) => void }) => { calls.push(options); })
}));
const { createModelComparison } = await import('./model-compare');

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); calls.length = 0; });

const MIN = 60_000, DAY = '2026-12-13', NOON = '2026-12-13T12:00:00Z';
const GUSTS = { status: 'hazard', stars: null, factor: 'gusts', limit: 'gusts', hazards: [{ id: 'gusts' }], advisories: [], missing: [], windChecks: 'unknown',
  gust: { state: 'unread' }, rain: { state: 'unread' }, stormLevel: { kind: 'absent' }, text: 'Gusts' } as const;
/** An hour valid at `validTime` over `spanH` hours, with `climbMps`, a hazard when `hazard`. */
function hour(climbMps: number, { validTime = NOON, hazard = false, spanH = 1 } = {}): ModelHour & { day: string } {
  const frame = { id: validTime, validTime, intervalStart: new Date(Date.parse(validTime) - spanH * 3_600_000).toISOString(), intervalEnd: validTime, layers: {} };
  const card = { climbMps, liftMslM: 2000, cloudBase: false, noLift: false, gustMps: 9, windMps: 3, windFromDeg: 270, launchGustKmh: null, liftAglM: 1500, stars: hazard ? GUSTS : null };
  return { frame, day: DAY, card, wind: { speedMps: 3, directionDeg: 270 }, gustMax: true, rainMmPerHour: 0.4, flyableClimbMps: hazard ? null : climbMps } as never;
}
const ready = (model: string, expiresAtMs: number, hours: ReturnType<typeof hour>[]): ModelDaysRow => ({
  model, label: model, spacingM: 7000, state: 'ready', build: { manifest: { cycle: '2026-12-13T00:00:00Z', source: {} }, expiresAtMs } as unknown as PinnedBuild,
  days: { [DAY]: { hour: hours.find(item => item.flyableClimbMps !== null) ?? null, noLift: false } }, hours
} as never);

function setup() {
  const window = new Window();
  vi.stubGlobal('HTMLButtonElement', window.HTMLButtonElement);
  vi.stubGlobal('document', window.document);
  const host = window.document.createElement('div') as unknown as HTMLElement;
  const comparison = createModelComparison({
    api: {} as never, point: () => ({ lat: 46, lon: 7 }), builds: () => [], units: () => 'metric', currentModel: () => 'gfs', selectModel: () => {}
  });
  const row = (model: string) => host.querySelector(`tr[data-model="${model}"]`)!;
  return { host, comparison, row };
}

it('stops comparing a run once it expires, and refetches without blanking the live rows', () => {
  vi.useFakeTimers({ now: 0 });
  const { host, comparison } = setup();
  comparison.show(host, [DAY], 'UTC');
  // ICON-EU has the stronger climb but its run expires in 10 minutes.
  calls[0]!.onRows!([ready('icon-eu', 10 * MIN, [hour(3)]), ready('gfs', 600 * MIN, [hour(2)])]);
  const at = (model: string) => host.querySelector(`tr[data-model="${model}"]`)!;
  expect(at('icon-eu').querySelector('[data-best]')).not.toBeNull();
  vi.advanceTimersByTime(11 * MIN);
  expect(at('icon-eu').getAttribute('data-state')).toBe('unavailable');
  // The same view shown again reads the expired model afresh; the live row stays drawn meanwhile.
  comparison.show(host, [DAY], 'UTC');
  expect(calls).toHaveLength(2);
  calls[1]!.onRows!([{ model: 'icon-eu', label: 'icon-eu', spacingM: 7000, state: 'loading' }, { model: 'gfs', label: 'gfs', spacingM: 25_000, state: 'loading' }]);
  expect(at('gfs').getAttribute('data-state')).toBe('ready');
  expect(at('icon-eu').getAttribute('data-state')).toBe('loading');
  // Nothing expired since: showing again only redraws.
  comparison.show(host, [DAY], 'UTC');
  expect(calls).toHaveLength(2);
  comparison.close();
});

it('shows each model at the selected hour and marks the strongest climb outside hazard hours and expired runs', () => {
  vi.useFakeTimers({ now: 0 });
  const { host, comparison, row } = setup();
  comparison.show(host, [DAY], 'UTC', NOON);
  calls[0]!.onRows!([
    // The strongest climb, in gusts.
    ready('rrfs', 600 * MIN, [hour(4, { hazard: true })]),
    ready('hrdps', 600 * MIN, [hour(2)]),
    // A 3-hourly run: its 14:00 frame, 2 h later, stands for noon.
    ready('gfs', 600 * MIN, [hour(1.5, { validTime: '2026-12-13T14:00:00Z', spanH: 3 })]),
    // No frame at noon or within 2 h after it.
    ready('icon-eu', 600 * MIN, [hour(1, { validTime: '2026-12-13T09:00:00Z' })]),
    // Stronger, but its run expires in 10 minutes.
    ready('icon', 10 * MIN, [hour(3)])
  ]);
  const best = () => [...host.querySelectorAll('tr[data-model]')].filter(tr => tr.querySelector('[data-best]')).map(tr => tr.getAttribute('data-model'));
  expect(host.querySelector('thead')!.textContent).toBe('Peaks12:00');
  expect(best()).toEqual(['icon']);
  // The hazard hour shows its glyph and words, as the card does.
  expect(row('rrfs').querySelector('.point-hazard[data-hazard]')?.getAttribute('aria-label')).toBe('Gusts');
  expect(row('hrdps').querySelector('.point-hazard')).toBeNull();
  // The covering frame's time and offset, and its 3-hour rain and gust.
  expect(row('gfs').textContent).toContain('14:00, +2 h');
  expect(row('gfs').querySelector('[title^="Rain"]')?.textContent).toBe('0.4 mm/h3 h');
  expect(row('gfs').querySelector('[title^="Layer mean wind"]')?.getAttribute('title')).toBe('Layer mean wind · Gust 3 h max');
  expect([...row('icon-eu').querySelectorAll('td')].map(td => td.textContent)).toEqual(['—', '—', '—', '—']);
  // Stepping the hour redraws without a request; the header switches to the daily peaks and back.
  comparison.show(host, [DAY], 'UTC', '2026-12-13T09:00:00Z');
  expect(calls).toHaveLength(1);
  expect([...row('icon-eu').querySelectorAll('td')][1]!.textContent).toBe('1.0 m/stop 2,000 m');
  (host.querySelector('thead button') as HTMLButtonElement).click();
  expect(host.querySelector('thead')!.textContent).toBe('09:00Sun 13');
  (host.querySelector('thead button') as HTMLButtonElement).click();
  expect(host.querySelector('thead')!.textContent).toBe('Peaks09:00');
  // A run that expires leaves the ranking at once.
  comparison.show(host, [DAY], 'UTC', NOON);
  vi.advanceTimersByTime(11 * MIN);
  expect(row('icon').getAttribute('data-state')).toBe('unavailable');
  expect(best()).toEqual(['hrdps']);
  comparison.close();
});
