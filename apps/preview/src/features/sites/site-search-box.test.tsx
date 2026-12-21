// @vitest-environment happy-dom
import { fixtureBuild } from '~tests/forecast-fixture';
import { createStartup } from '../../app/startup';
import { waitFor } from '~tests/wait-for.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render, type ComponentProps } from 'preact';
import { FIT_CROSS, FIT_OFF, FIT_ON, FIT_PLAIN, launchFit, siteMarksVersion, type LaunchFit } from './launch-fit';
import type { SiteHit } from './site-search';
import { SiteSearch } from './site-search-box';

let host: HTMLElement;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); });
afterEach(() => { render(null, host); host.remove(); });
const mount = (props: Partial<ComponentProps<typeof SiteSearch>>) => render(
  <SiteSearch units="metric" disabled={false} onPrepare={async () => true} onFind={() => []} onMarks={() => null} onLocate={() => {}} onOpen={() => {}} {...props} />, host);

it('opens the hit a pilot clicks, a place without a launch mark', async () => {
  const onOpen = vi.fn();
  const town: SiteHit = { name: 'Annecy', lat: 45.9, lon: 6.117, region: 'Haute-Savoie', country: 'FR', distanceM: 2500, bearing: 320, place: true };
  mount({ onFind: () => [{ title: 'Places', hits: [town] }], onMarks: () => ({ hour: '13:00', mark: () => FIT_ON }), onOpen });
  host.querySelector<HTMLButtonElement>('#site-search-open')!.click();
  await waitFor(() => expect(host.querySelector('#site-result-0')).not.toBeNull());
  const option = host.querySelector<HTMLButtonElement>('#site-result-0')!;
  expect(option.querySelector('[data-mark]')).toBeNull();
  option.click();
  expect(onOpen).toHaveBeenCalledWith(town);
});

it('shows the empty state when nothing matches', async () => {
  mount({});
  host.querySelector<HTMLButtonElement>('#site-search-open')!.click();
  await waitFor(() => expect(host.querySelector('input[type="search"]')).not.toBeNull());
  const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  input.value = 'nowhere-xyz';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await waitFor(() => expect(host.querySelector<HTMLElement>('[role="status"]')!.hidden).toBe(false));
});

it('shared FIT_CROSS ring uses neutral Check accessible text', async () => {
  const sw = (2 << 10) | (1 << 8) | (1 << 12); // SW good (225°), S and W possible (45° cross)
  const at = (kmh: number, fromDeg: number) => ({ mps: kmh / 3.6, fromDeg });
  const calm = at(10, 225);
  const cases: readonly { name: string; fit: LaunchFit; mark: string | null; words: string | null }[] = [
    { name: 'Missing gust', fit: launchFit({ wind: sw }, at(15, 225), calm, null), mark: null, words: null },
    { name: 'Gust 32', fit: launchFit({ wind: sw }, at(15, 225), calm, 32), mark: 'cross', words: 'Check' },
    { name: 'Estimated', fit: launchFit({ wind: sw, windEstimated: true }, at(15, 225), calm, 15), mark: 'cross', words: 'Check' },
    { name: 'Cross 45', fit: launchFit({ wind: sw }, at(15, 270), calm, 15), mark: 'cross', words: 'Check' },
    { name: 'On sector', fit: launchFit({ wind: sw }, at(15, 225), calm, 15), mark: 'on', words: 'Wind on' },
    { name: 'Off sector', fit: launchFit({ wind: sw }, at(15, 45), calm, 15), mark: 'off', words: 'Wind off' },
    { name: 'No aloft', fit: launchFit({ wind: sw }, at(15, 225), null, 15), mark: null, words: null },
  ];
  expect(cases.map(c => c.fit)).toEqual([FIT_PLAIN, FIT_CROSS, FIT_CROSS, FIT_CROSS, FIT_ON, FIT_OFF, FIT_PLAIN]);
  const hits: SiteHit[] = cases.map((c, index) => ({
    name: c.name, lat: 45 + index * 0.01, lon: 6, distanceM: 1000, bearing: 0,
  }));
  const fitByLat = new Map(cases.map((c, index) => [hits[index]!.lat, c.fit]));
  mount({ onFind: () => [{ title: 'Nearby', hits }], onMarks: () => ({ hour: '13:00', mark: site => fitByLat.get(site.lat) ?? FIT_PLAIN }) });
  host.querySelector<HTMLButtonElement>('#site-search-open')!.click();
  await waitFor(() => {
    expect(host.querySelectorAll('#site-search-results .site-result-mark')).toHaveLength(cases.length);
  });
  cases.forEach((c, index) => {
    const option = host.querySelector<HTMLButtonElement>(`#site-result-${index}`)!;
    const ring = option.querySelector<HTMLSpanElement>('.site-result-mark')!;
    const sr = option.querySelector<HTMLSpanElement>('.sr-only');
    expect(ring.getAttribute('data-mark')).toBe(c.mark);
    expect(ring.getAttribute('title')).toBe(c.words ? `${c.words} · 13:00` : null);
    expect(sr?.textContent ?? null).toBe(c.words ? `, ${c.words},` : null);
  });
});

it.each([
  ['metric', 'km/h', 'S 14 G19', 'SW 18 G–'],
  ['imperial', 'mph', 'S 9 G12', 'SW 11 G–']
] as const)('compares a launch and a saved pin under one hour in %s and clears old readings', async (units, unit, ridge, valley) => {
  const launch = { name: 'Montmin', lat: 45.81, lon: 6.24, distanceM: 2000, bearing: 0 };
  const pin = { ...launch, name: 'Doussard', lat: 45.78, own: true as const };
  const outside = { ...launch, name: 'Outside', lat: 40 };
  const wind = vi.fn((site: { lat: number }) => site === launch ? { mps: 4, fromDeg: 180, gustMps: 5.1 }
    : site === pin ? { mps: 5, fromDeg: 225, gustMps: null } : null);
  let current = true;
  mount({ units, onFind: () => [{ title: 'Favourites', favourites: true, hits: [launch, pin, outside] }, { title: 'Recent', hits: [{ ...launch, name: 'Recent' }] }],
    onMarks: () => current ? { hour: '13:00', gustWindowH: 1, wind, mark: () => FIT_ON, hazard: site => site === launch ? 'hazard' : site === pin ? 'clear' : 'unknown' } : null });
  expect(wind).not.toHaveBeenCalled();
  host.querySelector<HTMLButtonElement>('#site-search-open')!.click();
  const readings = () => Array.from(host.querySelectorAll('.site-result-away b'), item => item.textContent);
  await waitFor(() => expect(readings()).toEqual([ridge, valley, '–']));
  expect(host.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe(`Favourites, 13:00, SFC ${unit} · G 1h max`);
  expect(host.querySelector('#site-result-0 [data-hazard="hazard"]')).toBeTruthy();
  expect(host.querySelector('#site-result-0 [data-mark]')).toBeNull();
  expect(host.querySelector('#site-result-2 [data-hazard="unknown"]')).toBeTruthy();
  current = false;
  siteMarksVersion.value++;
  await waitFor(() => expect(readings()).toEqual([]));
  expect(host.textContent).not.toContain('13:00');
});

it('pins just the chosen two, discards the former hour and cancels on close', async () => {
  const build = fixtureBuild(), frame = build.manifest.frames[0]!;
  const initial = createStartup('', null, false).initial.forecast;
  const sites = ['Launch', 'Ignored', 'Landing'].map((name, lat) => ({ name, lat, lon: 1, distanceM: 0, bearing: 0, wind: 2 << 8 }));
  const cell = (value: number) => ({ value, status: 'valid' as const, support: 0, interpolated: true, surfaceId: 'gfs-native' });
  const compare = vi.fn<NonNullable<ComponentProps<typeof SiteSearch>['compare']>>().mockResolvedValueOnce([
    { ...frame, layers: { 'wind-10m-u': cell(0), 'wind-10m-v': cell(-5), 'wind-gust-10m': cell(8) } }, undefined
  ]).mockImplementation(() => new Promise(() => {}));
  const draw = (selectedFrame: string, visible = true) => mount({
    showPair: () => visible,
    forecast: { ...initial, resolving: false, timeZone: 'UTC', build, selectedFrame }, compare,
    onFind: () => [{ title: 'Favourites', favourites: true, hits: sites }]
  });
  draw(frame.id);
  const click = async (selector: string) => {
    await waitFor(() => expect(host.querySelector(selector)).toBeTruthy());
    host.querySelector<HTMLButtonElement>(selector)!.click();
  };
  await click('#site-search-open');
  await click('[aria-pressed="false"]');
  await click('#site-result-0');
  await waitFor(() => expect(host.querySelector('[aria-pressed="true"]')?.textContent).toContain('Launch'));
  expect(compare).not.toHaveBeenCalled();
  await click('#site-result-2');
  const readings = () => Array.from(host.querySelectorAll('.site-pair b'), item => item.textContent);
  await waitFor(() => expect(readings()).toEqual(['N 18 G29', '–']));
  expect(compare.mock.calls[0]![2]).toEqual([sites[0], sites[2]]);
  expect(host.textContent).not.toContain('Ignored');
  expect(host.querySelector('.site-pair [data-hazard="hazard"]')).toBeTruthy();
  draw(frame.id, false);
  expect(host.querySelector('.site-pair')).toBeNull();
  draw(build.manifest.frames[1]!.id);
  expect(readings()).toEqual(['–', '–']);
  await waitFor(() => expect(compare).toHaveBeenCalledTimes(2));
  await click('[aria-label="Close comparison"]');
  await waitFor(() => expect(compare.mock.calls[1]![3].aborted).toBe(true));
});
