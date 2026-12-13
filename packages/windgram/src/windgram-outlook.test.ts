// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { outlookShiftKit, type PointFrame } from '@av/client';
import { disposePointWindgram, renderPointWindgram } from './point-windgram.ts';
import { readWindgram } from './windgram-inspector.ts';
import { renderWindgramSvg } from './windgram-chart.ts';
import { outlookClimbMps } from './windgram-format.ts';
import { outlookBannerLabel } from './point-view-mode.ts';
import { fixture, point } from './windgram-test-fixture.ts';
import { merged, stitchedView, tile } from '../../../tests/windgram-harness.ts';

/** GFS 168 h, map to 72 h (40 frames), from the fixture's 30 Oct 00Z run, at a New York point (UTC-4 then UTC-5). */
const HOURS = [...Array.from({ length: 24 }, (_, i) => i + 1), ...Array.from({ length: 48 }, (_, i) => 27 + i * 3)];

function outlook() {
  const data = fixture(HOURS, 40), frames = merged({ sample: data.sample, profile: data.profile }) as PointFrame[];
  const rate = (frame: PointFrame, value: number | 'hazard') => {
    frame.layers['star-rating'] = value === 'hazard' ? { ...frame.layers['sfc-temp-c']!, status: 'hazard', value: null } : { ...frame.layers['sfc-temp-c']!, status: 'valid', value };
  };
  for (const frame of frames) rate(frame, 2.4);
  // Wednesday 4 Nov: a storm at 13:00 local.
  rate(frames.find(frame => frame.validTime === '2026-11-04T18:00:00.000Z')!, 'hazard');
  return { ...data, frames };
}

function panel(frameId: string, viewMode: '1d' | '3d', width = 1000, changed = false) {
  const { build, frames } = outlook();
  // The previous run as the same build with Tuesday 3 at 4½★: the banner shows `5→2★`.
  const previous = changed ? { build, stars: new Map(frames.map(frame => [frame.id, /^2026-11-03T[12]/.test(frame.validTime) ? 4.5 : 2.4] as const)), kit: outlookShiftKit } : undefined;
  const other = new Window();
  vi.spyOn(other, 'getComputedStyle').mockImplementation(() => ({ maxHeight: '400px' }) as never);
  const container = other.document.createElement('div') as unknown as HTMLElement;
  const render = () => renderPointWindgram(container, { frames }, build, { point, frameId, unitSystem: 'metric', viewMode, totalFrames: frames.length, previous, onFrame: vi.fn() });
  render();
  Object.defineProperty(container.querySelector<HTMLElement>('.av-windgram-host')!, 'clientWidth', { configurable: true, value: width });
  render();
  const banners = [...container.querySelectorAll('.wg-day-banner')].map(node => ({
    day: node.getAttribute('data-windgram-day'), outlook: /\bis-outlook\b/.test(node.outerHTML.slice(0, node.outerHTML.indexOf('>'))),
    label: node.querySelector('.wg-day-banner-label')?.textContent, change: node.querySelector('.wg-day-banner-change')?.textContent ?? null, name: node.getAttribute('aria-label'), title: node.querySelector('title')?.textContent
  }));
  const html = container.innerHTML;
  disposePointWindgram(container);
  return { banners, html };
}

describe('Windgram multi-day window', () => {
  it.each([54, 61])('leaves out a day with under 3 h of daylight at either end of a %i h run, so a phone\'s three days show no near-empty panel', (length) => {
    // From 30 Oct 00Z in New York: an evening on Thu 29, Fri 30 and Sat 31 whole, then Sunday to 01:00 (54 h) or 08:00 (61 h, sunrise ~06:30).
    const data = fixture(Array.from({ length }, (_, i) => i + 1), length), frames = merged({ sample: data.sample, profile: data.profile }) as PointFrame[];
    const other = new Window();
    vi.spyOn(other, 'getComputedStyle').mockImplementation(() => ({ maxHeight: '400px' }) as never);
    const container = other.document.createElement('div') as unknown as HTMLElement;
    const frameId = frames.find(frame => frame.validTime === '2026-10-31T18:00:00.000Z')!.id;
    const render = () => renderPointWindgram(container, { frames }, data.build, { point, frameId, unitSystem: 'metric', viewMode: '3d', totalFrames: frames.length, onFrame: vi.fn() });
    render();
    Object.defineProperty(container.querySelector<HTMLElement>('.av-windgram-host')!, 'clientWidth', { configurable: true, value: 390 });
    render();
    expect([...container.querySelectorAll('.wg-day-banner')].map(node => node.getAttribute('data-windgram-day'))).toEqual(['2026-10-30', '2026-10-31']);
    disposePointWindgram(container);
  });
});

describe('Windgram on outlook days', () => {
  it('marks outlook banners hollow with the word and names them with their figure; map days stay as they were', () => {
    const { frames } = outlook();
    const tuesday = frames.find(frame => frame.validTime === '2026-11-03T18:00:00.000Z')!.id;
    const { banners } = panel(tuesday, '3d');
    // The window opens on the picked day: the map ends Sunday 1 Nov at 19:00 local, so Monday on are outlook days.
    expect(banners.map(banner => [banner.day, banner.outlook])).toEqual([['2026-11-01', false], ['2026-11-02', true], ['2026-11-03', true]]);
    expect(banners[2]).toMatchObject({ label: 'Tue 3 · outlook', name: 'Zoom to Tuesday 3, outlook, about 2 stars', title: 'Tuesday 3, outlook, about 2 stars' });
    // Sunday holds the map's last frames and a 22:00 tail frame: a map day, named as before.
    expect(banners[0]).toMatchObject({ label: 'Sun 1', name: 'Zoom to Sun 1' });
    expect(panel(frames.find(frame => frame.validTime === '2026-11-04T18:00:00.000Z')!.id, '3d').banners[2]).toMatchObject({ label: 'Wed 4 · outlook', name: 'Zoom to Wednesday 4, outlook, hazard' });
  });

  it('draws the outlook pill on a phone-width panel, and in the day view', () => {
    const { frames } = outlook();
    const wednesday = frames.find(frame => frame.validTime === '2026-11-04T18:00:00.000Z')!.id;
    expect(panel(wednesday, '3d', 300).banners.map(banner => banner.label)).toEqual(['Mon · outlook', 'Tue · outlook', 'Wed · outlook']);
    expect(panel(wednesday, '1d').banners).toEqual([expect.objectContaining({ day: '2026-11-04', outlook: true, label: 'Wed 4 · outlook' })]);
  });

  it('adds the change since the previous run to a changed outlook day, muted, and its was-clause to the name', () => {
    const { frames } = outlook();
    const tuesday = frames.find(frame => frame.validTime === '2026-11-03T18:00:00.000Z')!.id;
    const wide = panel(tuesday, '3d', 1000, true).banners;
    expect(wide.map(banner => banner.change)).toEqual([null, null, '5→2★']);
    expect(wide[2]).toMatchObject({ label: 'Tue 3 · outlook 5→2★', name: 'Zoom to Tuesday 3, outlook, about 2 stars, was 5 stars at 00Z' });
    // A phone's three-day pill gives up the date, then the word: the figures stay.
    expect(panel(tuesday, '3d', 300, true).banners[2]).toMatchObject({ label: 'Tue · 5→2★', change: '5→2★' });
    expect(panel(tuesday, '1d', 390, true).banners[0]).toMatchObject({ label: 'Tue 3 · outlook 5→2★' });
  });

  it('fits the banner text to its pill: date, word, weekday, then the change', () => {
    expect([180, 120, 80, 50, 30].map(width => outlookBannerLabel('2026-11-03', width, '5→2★'))).toEqual([
      ['Tue 3 · outlook ', '5→2★'], ['Tue · outlook ', '5→2★'], ['Tue · ', '5→2★'], ['', '5→2★'], ['Tue', '']
    ]);
    // `★` and `→` count wider than a letter: 89 px holds `Tue 5★→hazard`, 85 px only the change.
    expect(outlookBannerLabel('2026-11-03', 85, '5★→hazard')).toEqual(['', '5★→hazard']);
    // A 375 px phone's three-day pill is just under 66 px; the change renders 58 px wide.
    expect(outlookBannerLabel('2026-11-03', 65.5, '5★→hazard')).toEqual(['', '5★→hazard']);
    expect(outlookBannerLabel('2026-11-03', 90, '5★→hazard')).toEqual(['Tue ', '5★→hazard']);
    expect(outlookBannerLabel('2026-11-03', 120)).toEqual(['Tue 3 · outlook', '']);
  });

  it('shows outlook columns\' lift muted and rounded, and rounds the hover tile there', () => {
    const { forecast, frames } = outlook();
    const site = forecast(frames);
    const view = stitchedView(site, { widthPx: 900, heightPx: 400, dateKeys: ['2026-11-01', '2026-11-03'], outlookDays: new Map([['2026-11-03', '']]) });
    const svg = renderWindgramSvg(view);
    // Every column keeps its lift figure; outlook ones read `~2` in a muted group.
    const muted = [...svg.matchAll(/<g class="wg-lift-outlook">\s*(?:<rect[^>]*\/>\s*)?<text[^>]*>([^<]*)<\/text>\s*<\/g>/g)].map(match => match[1]);
    const outlookColumns = view.timeAxis.filter(tick => tick.hourIndex !== null && view.sourceHours[tick.hourIndex]?.outlook && view.dayPanels!.some(p => p.visibleAxisIndices.includes(view.timeAxis.indexOf(tick)))).length;
    expect(muted.length).toBe(outlookColumns);
    expect(muted.length).toBeGreaterThan(0);
    expect(muted.every(text => /^(~\d+|—)$/.test(text!))).toBe(true);
    expect((svg.match(/class="wg-lift wg-lift-stitched"/g) ?? []).length).toBeGreaterThan(muted.length);
    const outlookHour = view.sourceHours.findIndex(hour => hour.outlook);
    expect(outlookHour).toBeGreaterThan(0);
    const t = tile(), reading = readWindgram(view, outlookHour, 1500);
    expect(reading.outlook).toBe(true);
    const clear = { heightAglM: 300, cloudLayers: [], activeCloudLayer: null, nearestCloudTopBelowM: null };
    t.paint({ ...reading, ...clear, estimatedClimbMps: 1.37, nearestCloudBaseAboveM: 1500 + 620, speedKt: 12, directionDeg: 200 }, '', '');
    expect(t.texts('tile-climb-val', 'tile-wind-speed', 'tile-wind-dir')).toEqual(['+1.5 m/s', '20 km/h', 'S']);
    expect(t.text('tile-cloud-text')).toMatch(/Base \+500 m$/);
    t.paint({ ...reading, ...clear, estimatedClimbMps: 1.37, nearestCloudBaseAboveM: 1500 + 620, speedKt: 12, directionDeg: 200, outlook: false }, '', '');
    expect(t.texts('tile-climb-val', 'tile-wind-speed', 'tile-wind-dir')).toEqual(['+1.4 m/s', '22 km/h', 'SSW']);
    expect(t.text('tile-cloud-text')).toMatch(/Base \+620 m$/);
    // A clearance rounds down, never up, and under one step reads `<250 m`; a weak climb rounds to `~0` and stays weak
    // lift, and the bar and band follow.
    t.paint({ ...reading, ...clear, estimatedClimbMps: 0.2, nearestCloudBaseAboveM: 1500 + 230 }, '', '');
    expect(t.texts('tile-climb-val', 'tile-climb-sub')).toEqual(['~0 m/s', 'Weak lift']);
    expect(t.text('tile-cloud-text')).toMatch(/Base <250 m$/);
    expect(t.cls('tile-climb-val')).toContain('is-muted');
    t.paint({ ...reading, ...clear, heightAglM: null, nearestCloudBaseAboveM: null, nearestCloudTopBelowM: 1500 - 200 }, '', '', { unit: 'imperial' });
    expect(t.text('tile-cloud-text')).toMatch(/Top <1,000 ft$/);
    // Gusts take the wind's 5 km/h step; calm reads `<5 km/h` from one of 8 points.
    t.paint({ ...reading, ...clear, heightAglM: 50, speedKt: 10.8, surfaceWindSpeedMps: 3, gustKt: 12.5, directionDeg: 200 }, '', '');
    expect(t.texts('tile-wind-speed', 'tile-wind-dir')).toEqual(['20 km/h', 'S · G25']);
    t.paint({ ...reading, ...clear, speedKt: 1.5, gustKt: null, directionDeg: 200 }, '', '');
    expect(t.texts('tile-wind-speed', 'tile-wind-dir')).toEqual(['<5 km/h', 'S']);
    // A gust that stands out never rounds onto the wind (17.6 and 22.3 mph would both read 20), and a light wind beside a
    // gust reads `<5`, never `calm`.
    t.paint({ ...reading, ...clear, heightAglM: 50, speedKt: 15.3, surfaceWindSpeedMps: 15.3 / 1.943844, gustKt: 19.4, directionDeg: 200 }, '', '', { unit: 'imperial' });
    expect(t.texts('tile-wind-speed', 'tile-wind-dir')).toEqual(['20 mph', 'S · G25']);
    t.paint({ ...reading, ...clear, heightAglM: 50, speedKt: 1.5, surfaceWindSpeedMps: 1.5 / 1.943844, gustKt: 9, directionDeg: 200 }, '', '');
    expect(t.texts('tile-wind-speed', 'tile-wind-dir')).toEqual(['<5 km/h', 'S · G15']);
    // Near the ground a 10 m gust under the hover height's wind is left out, never raised over it.
    t.paint({ ...reading, ...clear, heightAglM: 100, speedKt: 30 / 1.852, surfaceWindSpeedMps: 10 / 3.6, gustKt: 20 / 1.852, directionDeg: 90 }, '', '');
    expect(t.texts('tile-wind-speed', 'tile-wind-dir')).toEqual(['30 km/h', 'E']);
    t.paint({ ...reading, ...clear, heightAglM: 100, speedKt: 30 / 1.852, surfaceWindSpeedMps: 10 / 3.6, gustKt: 20 / 1.852, directionDeg: 90 }, '', '', { unit: 'imperial' });
    expect(t.texts('tile-wind-speed', 'tile-wind-dir')).toEqual(['20 mph', 'E']);
    // A strong ground gust is the near-ground gust at 150 m and reads `Gnd` above it, at its own figure.
    const strong = { ...reading, ...clear, speedKt: 30 / 1.852, surfaceWindSpeedMps: 10 / 3.6, gustKt: 40 / 1.852, directionDeg: 90 };
    expect([150, 151].map(heightAglM => { t.paint({ ...strong, heightAglM }, '', ''); return t.text('tile-wind-dir'); })).toEqual(['E · G40', 'E · Gnd G40']);
    // Map hours keep their exact figures.
    t.paint({ ...reading, ...clear, heightAglM: 50, speedKt: 15.3, surfaceWindSpeedMps: 15.3 / 1.943844, gustKt: 19.4, directionDeg: 200, outlook: false }, '', '', { unit: 'imperial' });
    expect(t.texts('tile-wind-speed', 'tile-wind-dir')).toEqual(['18 mph', 'SSW · G22']);
    t.paint({ ...reading, estimatedClimbMps: 1.37, heightAglM: 300 }, '', '', { unit: 'imperial' });
    expect(t.text('tile-climb-val')).toBe('+300 ft/min');
  });

  it('rounds an outlook climb on its step, never to -0', () => {
    expect([outlookClimbMps(-0.25, 'metric'), outlookClimbMps(0.74, 'metric'), outlookClimbMps(1.6, 'imperial') * 196.850394]).toEqual([0, 0.5, expect.closeTo(300, 6)]);
    expect(Object.is(outlookClimbMps(-0.2, 'metric'), -0)).toBe(false);
  });
});
