// @vitest-environment happy-dom
import type { PointFrame } from '@av/client';
import { SUPPORT_CUMULUS } from '@av/contracts/layers';
import { updraftClimbBand } from '@av/contracts/units';
import { describe, expect, it } from 'vitest';
import { SCENARIOS } from './fixtures/scenarios.ts';
import { scenarioForecast } from './fixtures/sounding.ts';
import type { PublishedForecastHour, SiteForecast } from './internal-meteo.ts';
import { localDateKey } from './internal-meteo.ts';
import { meteogramKeyMarkup, renderMeteogram, type MeteogramInput } from './meteogram.ts';
import { daylightForDate } from './windgram-time-axis.ts';

const base = scenarioForecast(SCENARIOS[0]!);
const { timeZone } = base.site;
const day = localDateKey(base.hours[12]!.validAt, timeZone);
type Surface = Partial<PublishedForecastHour['surface']>;
/** The fixture day with `surface` overrides by local hour; `keep` picks the hours loaded. */
const forecast = (surface: (h: number) => Surface = () => ({}), keep: (h: number) => boolean = () => true): SiteForecast => ({
  ...base,
  hours: base.hours.flatMap((hour, h) => keep(h) ? [{ ...hour, surface: { ...hour.surface, ...surface(h) } }] : []),
});
type Cell = { status: string; value: number | null; support?: number };
/** A point frame with the given layer cells. */
const pointFrame = (layers: Record<string, Cell>) => ({ layers }) as unknown as PointFrame;
const valid = (value: number, support = 0): Cell => ({ status: 'valid', value, support });
const draw = (fc: SiteForecast, extra: Partial<MeteogramInput> & { frames?: (h: number) => Record<string, Cell> } = {}) => {
  const index = new Map(base.hours.map((hour, h) => [hour.validAt, h]));
  const { frames = () => ({}), ...rest } = extra;
  return renderMeteogram({
    hours: fc.hours, axis: base.hours.map(hour => hour.validAt), days: [{ key: day, daylight: daylightForDate(base, day, timeZone), outlook: false }], timeZone,
    width: 600, height: 320, system: 'metric', theme: 'paper', semantics: { gust: 'instant', precipitation: 'instantRate' },
    frame: validAt => pointFrame(frames(index.get(validAt)!)), gustWindowH: () => 1, idPrefix: 't', ...rest,
  });
};
const parse = (markup: string) => new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${markup}</svg>`, 'image/svg+xml').documentElement;
const svg = (drawn: ReturnType<typeof draw>) => new DOMParser().parseFromString(drawn.svg, 'image/svg+xml').documentElement;
const cursorX = (drawn: ReturnType<typeof draw>, validAt: string) => Number(/M([\d.]+)/.exec(parse(drawn.cursor(validAt)).querySelector('.wg-mg-cursor')!.getAttribute('d')!)![1]);
const at = (h: number) => base.hours[h]!.validAt;
const ground = base.hours[12]!.fineTerrainM ?? base.hours[12]!.modelTerrainM!;
const lift = (top: number, w = 2, cu = false) => ({ 'usable-lift-msl': valid(top), 'usable-lift-agl': valid(top - ground), 'thermal-velocity': valid(w, cu ? SUPPORT_CUMULUS : 0), 'surface-lcl-msl': valid(ground + 900) });
const noLift = { 'usable-lift-msl': { status: 'no-usable-lift', value: null }, 'usable-lift-agl': { status: 'no-usable-lift', value: null } };

describe('Meteogram', () => {
  it('folds the night to a sixth; hourAt finds the spanned hour', () => {
    const fc = forecast(), drawn = draw(fc);
    const daylight = daylightForDate(fc, day, timeZone)!;
    expect(Date.parse(at(2)) < daylight.sunrise - 3_600_000).toBe(true);
    const night = [1, 2].map(h => cursorX(drawn, at(h))), noon = [12, 13].map(h => cursorX(drawn, at(h)));
    expect((night[1]! - night[0]!) / (noon[1]! - noon[0]!)).toBeCloseTo(1 / 6, 2);
    for (const h of [0, 3, 12, 23]) expect(drawn.hourAt(cursorX(drawn, at(h)))).toBe(at(h));
    expect(drawn.hourAt(0)).toBeNull();
  });

  it('keeps its axis while hours load: an hour not loaded is hatched and spans the same place', () => {
    const all = draw(forecast()), part = draw(forecast(() => ({}), h => h < 12));
    for (const h of [3, 12, 20]) expect(cursorX(part, at(h))).toBe(cursorX(all, at(h)));
    expect(svg(part).querySelectorAll('[fill^="url(#t-mg-hatch)"]').length).toBeGreaterThan(svg(all).querySelectorAll('[fill^="url(#t-mg-hatch)"]').length);
    expect(part.readout(at(15))).toMatch(/loading$/);
  });

  it('draws the card\'s ceiling as a column in the net climb\'s band, capped white where cloud base sets it', () => {
    const fc = forecast();
    const drawn = draw(fc, { frames: h => h === 12 ? lift(ground + 1500, 2) : h === 14 ? lift(ground + 1500, 2, true) : {} });
    const columns = [...svg(drawn).querySelectorAll('[class^="wg-climb-"]')];
    expect(columns).toHaveLength(2);
    expect(columns[0]!.getAttribute('class')).toBe(updraftClimbBand(2)!.className);
    // Cumulus: the ceiling drops to the LCL, 900 m up, under its cap.
    expect(Number(columns[1]!.getAttribute('height'))).toBeLessThan(Number(columns[0]!.getAttribute('height')));
    expect(svg(drawn).querySelectorAll('.wg-mg-base')).toHaveLength(1);
    expect(drawn.readout(at(14))).toMatch(/ceiling [\d,]+ m at cloud base, climb \d\.\d m\/s/);
    expect(parse(drawn.cursor(at(14))).querySelector('.wg-mg-val-lift')!.textContent).toMatch(/ m ☁$/);
    // The panel tops at the run's highest ceiling, up to ground + 5,000 m: past that a column is clipped and marked.
    expect(svg(draw(fc, { frames: h => h === 12 ? lift(ground + 4000) : {} })).querySelector('.wg-mg-over')).toBeNull();
    expect(svg(draw(fc, { frames: h => h === 12 ? lift(ground + 6000) : {} })).querySelector('.wg-mg-over')).not.toBeNull();
  });

  it('draws an outlook hour\'s ceiling from the model column, rough', () => {
    const fc = { ...base, hours: base.hours.map(hour => ({ ...hour, mapLift: { msl: undefined, agl: undefined, mslM: null, aglM: null, terrainM: null }, nativeUsableLiftTopM: ground + 1200, thermalVelocityMps: 2 })) };
    const drawn = draw(fc);
    expect(svg(drawn).querySelectorAll('.wg-mg-rough').length).toBeGreaterThan(0);
    expect(drawn.readout(at(13))).toMatch(/ceiling about [\d,]+ m/);
  });

  it('draws ∅ only once every daylight hour has loaded without lift', () => {
    expect(svg(draw(forecast(), { frames: () => noLift })).querySelector('.wg-mg-none')).not.toBeNull();
    expect(svg(draw(forecast(() => ({}), h => h !== 12), { frames: () => noLift })).querySelector('.wg-mg-none')).toBeNull();
    // A frame without the lift fields (an outlook hour) leaves the day open.
    expect(svg(draw(forecast())).querySelector('.wg-mg-none')).toBeNull();
  });

  it('heads each day with its best stars, ◌ for an outlook day and ⚠ for a hazard hour', () => {
    const stars = (h: number): Record<string, Cell> => h === 13 ? { 'star-rating': valid(3.4) } : h === 15 ? { 'star-rating': { status: 'hazard', value: null } } : {};
    const head = svg(draw(forecast(), { frames: stars })).querySelector('.wg-mg-head')!.textContent!;
    expect(head).toMatch(/^\w{3} \d+ \d(½)?★⚠$/);
    const outlook = svg(draw(forecast(), { days: [{ key: day, daylight: daylightForDate(base, day, timeZone), outlook: true }] })).querySelector('.wg-mg-head')!.textContent;
    expect(outlook).toMatch(/ ◌$/);
  });

  it('keeps the wind scale fixed and reddens gusts at the launch cross rule, less the hour-max excess', () => {
    const scale = (fc: SiteForecast) => [...svg(draw(fc)).querySelectorAll('.wg-mg-label')].map(t => t.textContent).filter(t => /^\d+$/.test(t!));
    expect(scale(forecast(() => ({ windSpeedMps: 1, windGustMps: 2 })))).toEqual(scale(forecast(() => ({ windSpeedMps: 20, windGustMps: 30 }))));
    expect(svg(draw(forecast(() => ({ windSpeedMps: 20, windGustMps: 30 })))).querySelector('.wg-mg-over.is-wind')).not.toBeNull();
    expect(svg(draw(forecast(() => ({ windSpeedMps: 4, windGustMps: 30 / 3.6 })))).querySelector('.wg-mg-gust.is-cross')).not.toBeNull();
    const hourMax = { semantics: { gust: 'hourMax', precipitation: null } } as const;
    expect(svg(draw(forecast(() => ({ windSpeedMps: 4, windGustMps: 32.9 / 3.6 })), hourMax)).querySelector('.wg-mg-gust.is-cross')).toBeNull();
    expect(svg(draw(forecast(() => ({ windSpeedMps: 4, windGustMps: 33 / 3.6 })), hourMax)).querySelector('.wg-mg-gust.is-cross')).not.toBeNull();
    expect(svg(draw(forecast(() => ({ windSpeedMps: 4, windGustMps: 35 / 3.6 })), { ...hourMax, gustWindowH: () => 3 })).querySelector('.wg-mg-gust.is-cross')).toBeNull();
  });

  it('spaces arrows on daylight hours and thins them on a narrow host', () => {
    const arrows = (width: number) => svg(draw(forecast(() => ({ windSpeedMps: 5, windDirectionDeg: 270 })), { width })).querySelectorAll('.wg-mg-arrow').length;
    expect(arrows(600)).toBeGreaterThan(arrows(240));
    expect(arrows(240)).toBeGreaterThan(0);
  });

  it('gives 3-hourly hours 3-hour spans and leaves a failed hour a gap', () => {
    const threeHourly = base.hours.filter((_, h) => h % 3 === 0 && h !== 12);
    const fc = { ...base, hours: threeHourly.map(hour => ({ ...hour, surface: { ...hour.surface, precipitationMmHr: 1 } })) };
    const drawn = draw(fc, { axis: threeHourly.map(hour => hour.validAt) }), x = (h: number) => cursorX(drawn, at(h));
    const bars = [...svg(drawn).querySelectorAll('.wg-mg-rain')].map(r => [Number(r.getAttribute('x')), Number(r.getAttribute('x')) + Number(r.getAttribute('width'))]);
    const mid = (x(9) + x(15)) / 2;
    expect(bars.some(([a, b]) => a! < mid && b! > mid)).toBe(false);
    expect(svg(drawn).querySelector('.wg-mg-wind')!.getAttribute('d')!.match(/M/g)).toHaveLength(2);
  });

  it('marks storm spells: the rating by day, CAPE and rain at night', () => {
    const wet = (h: number): Surface => h === 2 || h === 3 || h === 14 ? { capeJkg: 600, precipitationMmHr: 1 } : { capeJkg: 0, precipitationMmHr: 0 };
    // Star reason codes without flags: the factor's index (night 0, wind aloft 6, storm 14).
    const reason = (code: number): Record<string, Cell> => ({ 'star-rating-reason': valid(code) });
    expect(svg(draw(forecast(wet), { frames: h => reason(h === 14 ? 6 : 0) })).querySelectorAll('.wg-mg-storm')).toHaveLength(1);
    const stormy = draw(forecast(wet), { frames: h => reason(h === 14 ? 14 : 0) });
    expect(svg(stormy).querySelectorAll('.wg-mg-storm')).toHaveLength(2);
    expect(stormy.readout(at(2))).toMatch(/storm$/);
  });

  it('pills the cursor hour and reads wind, the wind 750 m up, cloud and rain', () => {
    const fc = forecast(() => ({ windSpeedMps: 5, windGustMps: 9, windDirectionDeg: 315, precipitationMmHr: 2, cloudCoverTotalPercent: 80 }));
    const drawn = draw(fc), cursor = parse(drawn.cursor(at(12)));
    expect(cursor.querySelector('.wg-mg-pill-label')!.textContent).toMatch(/^\w{3} \d+(a|p)$/);
    expect(cursor.querySelector('.wg-mg-val-wind')!.textContent).toBe('NW 18 G32');
    expect(cursor.querySelector('.wg-mg-val-aloft')!.textContent).toMatch(/^750 m \d+$/);
    expect(drawn.readout(at(12))).toMatch(/wind NW 18 km\/h, gusts 32 km\/h, 750 m up \d+ km\/h, cloud 80%, rain 2\.0 mm\/h/);
    expect([...cursor.querySelectorAll('.wg-mg-hour')].map(t => t.textContent)).toContain('3p');
    const imperial = draw(forecast(() => ({ precipitationMmHr: 0.5 })), { system: 'imperial' });
    expect(imperial.readout(at(12))).toMatch(/2,500 ft up \d+ mph, .*rain 0\.02 in\/h/);
    const flat = { ...fc, hours: fc.hours.map(hour => ({ ...hour, levels: [] })) };
    expect(draw(flat).readout(at(12))).not.toContain('750 m up');
  });

  it('keeps the 750 m tag beside the wind tag at the chart\'s edge', () => {
    const fc = { ...forecast(() => ({ windSpeedMps: 1.1, windGustMps: 1.2, windDirectionDeg: 315 })), site: base.site };
    const close = { ...fc, hours: fc.hours.map(hour => ({ ...hour, levels: hour.levels.map(level => ({ ...level, uWindMps: 2, vWindMps: 0 })) })) };
    const cursor = parse(draw(close).cursor(at(0)));
    expect(cursor.querySelector('.wg-mg-val-wind')).not.toBeNull();
    expect(cursor.querySelector('.wg-mg-val-aloft')).not.toBeNull();
  });

  it('darkens broken low cloud', () => {
    const cloud = (low: number) => svg(draw(forecast(() => ({ cloudCoverTotalPercent: 90, cloudCoverLowPercent: low })))).querySelectorAll('.wg-mg-cloud.is-low').length;
    expect(cloud(10)).toBe(0);
    expect(cloud(60)).toBeGreaterThan(0);
  });

  it('spans several days: narrow days shorten their names and marks, a day reached only by night is left off', () => {
    const shift = (hour: PublishedForecastHour, d: number) => ({ ...hour, validAt: new Date(Date.parse(hour.validAt) + d * 86_400_000).toISOString() });
    const hours = [0, 1, 2, 3, 4, 5, 6].flatMap(d => base.hours.map(hour => shift(hour, d)));
    const keys = [...new Set(hours.map(hour => localDateKey(hour.validAt, timeZone)))];
    const fc = { ...base, hours: hours.slice(0, -18) }, last = fc.hours.at(-1)!.validAt;
    const days = keys.map(key => ({ key, daylight: daylightForDate(fc, key, timeZone), outlook: key > keys[3]! }));
    const stars = (h: number): Record<string, Cell> => h === 13 ? { 'star-rating': valid(3.4) } : h === 15 ? { 'star-rating': { status: 'hazard', value: null } } : {};
    const narrow = renderMeteogram({ hours: fc.hours, axis: fc.hours.map(hour => hour.validAt), days, timeZone, width: 260, height: 320, system: 'metric', theme: 'navy',
      semantics: { gust: null, precipitation: null }, frame: validAt => pointFrame(stars(new Date(validAt).getUTCHours() - new Date(base.hours[0]!.validAt).getUTCHours())), gustWindowH: () => 1, idPrefix: 'n' });
    const heads = [...svg(narrow).querySelectorAll('.wg-mg-head')].map(t => t.textContent);
    expect(heads.every(name => /^((M|W|F|Sa|Su|Tu|Th)?\d+)$/.test(name!))).toBe(true);
    // About 30 px a day: the outlook days drop ◌ to keep their stars and hazard.
    const marks = [...svg(narrow).querySelectorAll('.wg-mg-stars')].map(t => t.textContent!);
    expect(marks.length).toBeGreaterThan(0);
    expect(marks.every(m => m === '3★⚠')).toBe(true);
    // Narrower still, every day keeps one mark, the hazard first.
    const tiny = renderMeteogram({ hours: fc.hours, axis: fc.hours.map(hour => hour.validAt), days, timeZone, width: 150, height: 320, system: 'metric', theme: 'navy',
      semantics: { gust: null, precipitation: null }, frame: validAt => pointFrame(stars(new Date(validAt).getUTCHours() - new Date(base.hours[0]!.validAt).getUTCHours())), gustWindowH: () => 1, idPrefix: 's' });
    expect(new Set([...svg(tiny).querySelectorAll('.wg-mg-stars')].map(t => t.textContent))).toEqual(new Set(['⚠']));
    // At 600 px a day carries them all.
    const wide = renderMeteogram({ hours: fc.hours, axis: fc.hours.map(hour => hour.validAt), days: days.slice(0, 2), timeZone, width: 900, height: 320, system: 'metric', theme: 'paper',
      semantics: { gust: null, precipitation: null }, frame: validAt => pointFrame(stars(new Date(validAt).getUTCHours() - new Date(base.hours[0]!.validAt).getUTCHours())), gustWindowH: () => 1, idPrefix: 'w' });
    expect(svg(wide).querySelector('.wg-mg-stars')!.textContent!.trim()).toBe('3★⚠');
    // The last day holds only night hours (the run ends before its sunrise): no header, no hours.
    expect(heads.length).toBe(keys.length - 1);
    expect(narrow.hours.at(-1)! <= last).toBe(true);
    expect(narrow.hours.some(validAt => localDateKey(validAt, timeZone) === keys.at(-1))).toBe(false);
  });

  it('draws a day without sun times (polar) as day', () => {
    const drawn = draw(forecast(), { days: [{ key: day, daylight: null, outlook: false }] });
    expect(svg(drawn).querySelectorAll('.wg-mg-night')).toHaveLength(0);
    expect(drawn.hours).toHaveLength(24);
  });

  it('marks the wind 750 m up past the scale', () => {
    const fc = { ...base, hours: base.hours.map(hour => ({ ...hour, levels: hour.levels.map(level => ({ ...level, uWindMps: 25, vWindMps: 0 })) })) };
    expect(svg(draw(fc)).querySelector('.wg-mg-over.is-aloft')).not.toBeNull();
  });

  it('keys every mark and prefixes its ids', () => {
    expect(meteogramKeyMarkup({ gust: 'hourMax', precipitation: 'windowMeanRate' }, 'metric')).toContain('Gust, hour max');
    expect(meteogramKeyMarkup({ gust: null, precipitation: null }, 'imperial')).toContain('Wind 2,500 ft up');
    expect(draw(forecast(), { idPrefix: 'p7' }).svg).toContain('id="p7-mg-clip"');
  });
});
