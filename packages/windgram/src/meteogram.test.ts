// @vitest-environment happy-dom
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
/** The fixture day with `surface` overrides by local hour; `keep` picks the hours drawn. */
const forecast = (surface: (h: number) => Surface = () => ({}), keep: (h: number) => boolean = () => true): SiteForecast => ({
  ...base,
  hours: base.hours.flatMap((hour, h) => keep(h) ? [{ ...hour, surface: { ...hour.surface, ...surface(h) } }] : []),
});
const draw = (fc: SiteForecast, extra: Partial<MeteogramInput> = {}) => renderMeteogram({
  hours: fc.hours, days: [{ key: day, daylight: daylightForDate(fc, day, timeZone), outlook: false }], timeZone,
  width: 600, height: 320, system: 'metric', theme: 'paper', semantics: { gust: 'instant', precipitation: 'instantRate' },
  starReason: () => null, gustWindowH: () => 1, idPrefix: 't', ...extra,
});
const parse = (markup: string) => new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${markup}</svg>`, 'image/svg+xml').documentElement;
const svg = (drawn: ReturnType<typeof draw>) => new DOMParser().parseFromString(drawn.svg, 'image/svg+xml').documentElement;
const cursorX = (drawn: ReturnType<typeof draw>, validAt: string) => Number(/M([\d.]+)/.exec(parse(drawn.cursor(validAt)).querySelector('.wg-mg-cursor')!.getAttribute('d')!)![1]);
const at = (fc: SiteForecast, h: number) => fc.hours.find(hour => new Date(hour.validAt).getTime() === new Date(base.hours[h]!.validAt).getTime())!.validAt;

describe('Meteogram', () => {
  it('folds the night to a third and keeps dusk and dawn at full width; hourAt finds the drawn hour', () => {
    const fc = forecast(), drawn = draw(fc);
    const daylight = daylightForDate(fc, day, timeZone)!;
    const hourOf = (h: number) => Date.parse(base.hours[h]!.validAt);
    const night = [1, 2].map(h => cursorX(drawn, at(fc, h))), noon = [12, 13].map(h => cursorX(drawn, at(fc, h)));
    expect(hourOf(2) < daylight.sunrise - 2 * 3_600_000).toBe(true);
    expect((night[1]! - night[0]!) / (noon[1]! - noon[0]!)).toBeCloseTo(1 / 3, 2);
    for (const h of [0, 3, 12, 23]) expect(drawn.hourAt(cursorX(drawn, at(fc, h)))).toBe(at(fc, h));
    expect(drawn.hourAt(0)).toBeNull();
  });

  it('gives 3-hourly hours 3-hour spans, leaves a failed hour a gap and breaks the line there', () => {
    const fc = forecast(() => ({ precipitationMmHr: 1 }), h => h % 3 === 0 && h !== 12);
    const rain = [...svg(draw(fc)).querySelectorAll('.wg-mg-rain')].map(r => Number(r.getAttribute('width')));
    const drawn = draw(fc), x = (h: number) => cursorX(drawn, at(fc, h));
    expect(Math.max(...rain)).toBeCloseTo(x(15) - x(12 + 3) + (x(18) - x(15)) - 2 * 1.2, 0);
    expect(svg(drawn).querySelector('.wg-mg-temp')!.getAttribute('d')!.match(/M/g)).toHaveLength(2);
    // Arrows still draw on a 3-hourly day.
    expect(svg(drawn).querySelectorAll('.wg-mg-arrow, .wg-mg-calm').length).toBeGreaterThan(2);
  });

  it('marks storm spells: the rating by day, CAPE and rain at night', () => {
    const wet = (h: number): Surface => h === 2 || h === 3 ? { capeJkg: 600, precipitationMmHr: 1 } : h === 14 ? { capeJkg: 600, precipitationMmHr: 1 } : { capeJkg: 0, precipitationMmHr: 0 };
    const fc = forecast(wet);
    // Star reason codes without flags: the factor's index (night 0, wind aloft 6, storm 14).
    const [NIGHT, WIND_ALOFT, STORM] = [0, 6, 14];
    const night = (validAt: string) => validAt === at(fc, 14) ? WIND_ALOFT : NIGHT;
    expect(svg(draw(fc, { starReason: night })).querySelectorAll('.wg-mg-storm')).toHaveLength(1);
    const stormy = (validAt: string) => validAt === at(fc, 14) ? STORM : NIGHT;
    expect(svg(draw(fc, { starReason: stormy })).querySelectorAll('.wg-mg-storm')).toHaveLength(2);
    expect(draw(fc, { starReason: stormy }).readout(at(fc, 2))).toMatch(/storm$/);
  });

  it('reddens gusts at the launch cross rule, less the hour-max excess of the frame\'s window', () => {
    const fc = forecast(() => ({ windSpeedMps: 4, windGustMps: 30 / 3.6 }));
    expect(svg(draw(fc)).querySelector('.wg-mg-gust.is-cross')).not.toBeNull();
    const hourMax = { semantics: { gust: 'hourMax', precipitation: null } } as const;
    expect(svg(draw(forecast(() => ({ windSpeedMps: 4, windGustMps: 32.9 / 3.6 })), hourMax)).querySelector('.wg-mg-gust.is-cross')).toBeNull();
    expect(svg(draw(forecast(() => ({ windSpeedMps: 4, windGustMps: 33 / 3.6 })), hourMax)).querySelector('.wg-mg-gust.is-cross')).not.toBeNull();
    expect(svg(draw(forecast(() => ({ windSpeedMps: 4, windGustMps: 35 / 3.6 })), { ...hourMax, gustWindowH: () => 3 })).querySelector('.wg-mg-gust.is-cross')).toBeNull();
  });

  it('leaves a failed hour on an hourly model a gap', () => {
    const fc = forecast(() => ({ precipitationMmHr: 1 }), h => h !== 12), drawn = draw(fc), x = (h: number) => cursorX(drawn, at(fc, h));
    expect(svg(drawn).querySelector('.wg-mg-temp')!.getAttribute('d')!.match(/M/g)).toHaveLength(2);
    const bars = [...svg(drawn).querySelectorAll('.wg-mg-rain')].map(r => [Number(r.getAttribute('x')), Number(r.getAttribute('x')) + Number(r.getAttribute('width'))]);
    const mid = (x(11) + x(13)) / 2;
    expect(bars.some(([a, b]) => a! < mid && b! > mid)).toBe(false);
    // The 1-hourly to 3-hourly step of a long run is no gap, also at the window's end: the next day's hours tell.
    const tail = forecast(() => ({}), h => h <= 12 || h % 3 === 0);
    expect(svg(draw(tail)).querySelector('.wg-mg-temp')!.getAttribute('d')!.match(/M/g)).toHaveLength(1);
    const late = forecast(() => ({}), h => h <= 19 || h === 22);
    const nextDay = { ...late, hours: [...late.hours, { ...late.hours.at(-1)!, validAt: new Date(Date.parse(late.hours.at(-1)!.validAt) + 3 * 3_600_000).toISOString() }] };
    const path = svg(draw(nextDay)).querySelector('.wg-mg-temp')!.getAttribute('d')!;
    expect(path.match(/M/g)).toHaveLength(1);
  });

  it('names the day on the axis, pills the cursor hour and places values by rank', () => {
    const fc = forecast(() => ({ temperatureC: 10, dewPointC: 9.8, windSpeedMps: 5, windGustMps: 9, precipitationMmHr: 0 }));
    const drawn = draw(fc), cursor = parse(drawn.cursor(at(fc, 7)));
    expect(cursor.querySelectorAll('.wg-mg-daytag-label, .wg-mg-pill-label').length).toBeGreaterThan(0);
    expect(cursor.querySelector('.wg-mg-pill-label')!.textContent).toMatch(/^(\w{3} )?\d+(a|p)$/);
    // The dew point sits on the temperature: its label drops.
    // Rain's label would sit on the dew point's at the panel's foot: rain, ranked lower, moves across the cursor.
    const wet = forecast(() => ({ temperatureC: 10, dewPointC: -5, precipitationMmHr: 2 })), labels = parse(draw(wet).cursor(at(wet, 7)));
    expect(['.wg-mg-val-dew', '.wg-mg-val-rain'].map(c => labels.querySelector(c)?.getAttribute('text-anchor'))).toEqual(['start', 'end']);
    expect(parse(draw(wet).cursor(at(wet, 7))).querySelector('.wg-mg-val-temp')).not.toBeNull();
    expect(drawn.readout(at(fc, 7))).toMatch(/temperature 10 °C, dew point 10 °C, rain 0 mm\/h, wind \w+ 18 km\/h, gusts 32 km\/h/);
    // Noon keeps its tick label beside the day's tag.
    expect([...parse(drawn.cursor(at(fc, 7))).querySelectorAll('.wg-mg-hour')].map(t => t.textContent)).toContain('12p');
  });

  it('reads imperial units, light rain to the hundredth, and the 750 m wind from the profile', () => {
    const fc = forecast(() => ({ temperatureC: 0, precipitationMmHr: 0.5 }));
    expect(draw(fc, { system: 'imperial' }).readout(at(fc, 12))).toContain('temperature 32 °F');
    expect(draw(fc, { system: 'imperial' }).readout(at(fc, 12))).toContain('rain 0.02 in/h');
    expect(draw(fc).readout(at(fc, 12))).toMatch(/750 m up \d+ km\/h/);
    const flat = { ...fc, hours: fc.hours.map(hour => ({ ...hour, levels: [] })) };
    expect(draw(flat).readout(at(flat, 12))).not.toContain('750 m up');
    expect(meteogramKeyMarkup({ gust: 'hourMax', precipitation: 'windowMeanRate' }, 'metric')).toContain('Gust, hour max');
  });

  it('keeps only the total cloud row on a low host', () => {
    const rows = (height: number) => new Set([...svg(draw(forecast(() => ({ cloudCoverTotalPercent: 90, cloudCoverLowPercent: 90 })), { height })).querySelectorAll('.wg-mg-cloud')].map(r => r.getAttribute('y'))).size;
    expect(rows(320)).toBeGreaterThan(1);
    expect(rows(220)).toBe(1);
  });

  it('prefixes its ids', () => {
    expect(draw(forecast(), { idPrefix: 'p7' }).svg).toContain('id="p7-mg-clip"');
  });
});
