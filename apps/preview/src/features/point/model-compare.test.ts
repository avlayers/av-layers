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
const NIGHT = { ...GUSTS, status: 'valid', stars: 0, factor: 'night', limit: 'night', hazards: [], text: '0★ (night)' } as const;
/** An hour valid at `validTime` over `spanH` hours, with `climbMps`, a hazard when `hazard`, and `stars` otherwise. */
function hour(climbMps: number, { validTime = NOON, hazard = false, spanH = 1, stars = null as typeof NIGHT | null } = {}): ModelHour {
  const frame = { id: validTime, validTime, intervalStart: new Date(Date.parse(validTime) - spanH * 3_600_000).toISOString(), intervalEnd: validTime, layers: {} };
  // A 9 m/s gust is 32.4 km/h: the card rounds it up.
  const card = { climbMps, liftMslM: 2000, cloudBase: false, noLift: false, gustMps: 9, windMps: 3, windFromDeg: 270, launchGustKmh: null, liftAglM: 1500, stars: hazard ? GUSTS : stars };
  return { frame, card, wind: { speedMps: 9, directionDeg: 270 }, gustMax: true, rainMmPerHour: 0.4, flyableClimbMps: hazard ? null : climbMps } as never;
}
/** A ready row whose run holds `hours` (and `more` frames it did not sample), sampled over `day`. */
const ready = (model: string, expiresAtMs: number, hours: ModelHour[], { day = DAY, more = [] as string[] } = {}): ModelDaysRow => ({
  model, label: model, spacingM: 7000, state: 'ready', day, hours,
  build: { manifest: { cycle: '2026-12-13T00:00:00Z', source: {}, frames: [...hours.map(item => item.frame), ...more.map(validTime => ({ validTime }))] }, expiresAtMs } as unknown as PinnedBuild,
  days: { [DAY]: { hour: hours.find(item => item.flyableClimbMps !== null) ?? null, noLift: false } }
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
    // A 3-hourly run: its 14:00 frame, 2 h later, stands for noon; its afternoon climb, strongest of all, ranks nothing.
    ready('gfs', 600 * MIN, [hour(5, { validTime: '2026-12-13T14:00:00Z', spanH: 3 })]),
    // No frame at noon or within 2 h after it.
    ready('icon-eu', 600 * MIN, [hour(1, { validTime: '2026-12-13T09:00:00Z' })]),
    // Stronger, but its run expires in 10 minutes.
    ready('icon', 10 * MIN, [hour(3)]),
    // A 0★ hour (night), and a run whose noon frame was not sampled.
    ready('av-wrf', 600 * MIN, [hour(0, { stars: NIGHT })]),
    ready('rrfs-x', 600 * MIN, [], { more: [NOON] })
  ]);
  const best = () => [...host.querySelectorAll('tr[data-model]')].filter(tr => tr.querySelector('[data-best]')).map(tr => tr.getAttribute('data-model'));
  // The hour view labels its columns; the first header toggles to the daily peaks.
  expect(host.querySelector('thead')!.textContent).toBe('12:00PeaksStarsClimbBL wind / G10mRain');
  expect(best()).toEqual(['icon']);
  // Every verdict cell shows something: 0★ (muted) for a rated zero, — without stars, the hour's text in the title.
  const verdict = (model: string) => row(model).querySelector('td')!;
  expect([verdict('av-wrf').textContent, verdict('av-wrf').title]).toEqual(['0★', '0★ (night)']);
  expect([verdict('hrdps').textContent, verdict('hrdps').title]).toEqual(['—', 'Stars unavailable']);
  expect(verdict('rrfs').title).toBe('Gusts');
  // An empty cell says whether the run has the hour.
  expect([verdict('icon-eu').title, verdict('rrfs-x').title]).toEqual(['Not in this run', 'Not sampled']);
  // The gust rounds up, as on the card; the layer-mean wind to nearest.
  expect(row('hrdps').querySelector('[title^="Layer mean wind"]')?.textContent).toBe('W 32\u00a0km/hG 33');
  // The hazard hour shows its glyph and words, as the card does.
  expect(row('rrfs').querySelector('.point-hazard[data-hazard]')?.getAttribute('aria-label')).toBe('Gusts');
  expect(row('hrdps').querySelector('.point-hazard')).toBeNull();
  // The covering frame's time and offset, and its 3-hour rain and gust.
  expect(row('gfs').textContent).toContain('14:00, +2 h');
  expect(row('gfs').querySelector('[title^="Rain"]')?.textContent).toBe('0.4 mm/h3 h');
  expect(row('gfs').querySelector('[title^="Layer mean wind"]')?.getAttribute('title')).toBe('Layer mean wind · Gust 3 h max');
  expect([...row('icon-eu').querySelectorAll('td')].map(td => td.textContent)).toEqual(['—', '—', '—', '—']);
  // Stepping the hour within its day redraws without a request; the header toggles to the daily peaks and back.
  comparison.show(host, [DAY], 'UTC', '2026-12-13T09:00:00Z');
  expect(calls).toHaveLength(1);
  expect([...row('icon-eu').querySelectorAll('td')][1]!.textContent).toBe('1.0 m/stop 2,000 m');
  const toggle = () => [...host.querySelectorAll('thead button')].map(node => `${node.textContent}:${(node as unknown as HTMLElement).ariaPressed}`);
  expect(toggle()).toEqual(['09:00:true', 'Peaks:false']);
  (host.querySelectorAll('thead button')[1] as HTMLButtonElement).click();
  expect(host.querySelector('thead')!.textContent).toBe('09:00PeaksSun 13');
  expect(toggle()).toEqual(['09:00:false', 'Peaks:true']);
  (host.querySelector('thead button') as HTMLButtonElement).click();
  expect(toggle()).toEqual(['09:00:true', 'Peaks:false']);
  // A run that expires leaves the ranking at once.
  comparison.show(host, [DAY], 'UTC', NOON);
  vi.advanceTimersByTime(11 * MIN);
  expect(row('icon').getAttribute('data-state')).toBe('unavailable');
  expect(best()).toEqual(['hrdps']);
  comparison.close();
});

it('samples a new day of the selected hour alone, keeping the peaks drawn meanwhile', () => {
  vi.useFakeTimers({ now: 0 });
  const { host, comparison, row } = setup();
  comparison.show(host, [DAY, '2026-12-14'], 'UTC', NOON);
  const first = [ready('gfs', 600 * MIN, [hour(2)])];
  calls[0]!.onRows!(first);
  expect(calls[0]).toMatchObject({ day: DAY, earlier: [] });
  comparison.show(host, [DAY, '2026-12-14'], 'UTC', '2026-12-14T12:00:00Z');
  // The next day: one more load, handed the rows whose peaks stay.
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({ day: '2026-12-14', earlier: first });
  calls[1]!.onRows!([{ model: 'gfs', label: 'gfs', spacingM: 25_000, state: 'loading' }]);
  expect(row('gfs').textContent).toContain('Loading…');
  (host.querySelectorAll('thead button')[1] as HTMLButtonElement).click();
  expect(row('gfs').querySelector('[data-best], .model-compare-climb')?.textContent).toBe('2.0 m/s');
  comparison.close();
});
