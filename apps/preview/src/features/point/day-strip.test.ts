import { expect, it } from 'vitest';
import { siteDay, type PointSeries } from '@av/client';
import { STAR_FLAG_STORM } from '@av/soaring';
import { fixtureBuild } from '~tests/forecast-fixture';
import { starHour } from '~tests/hour-fixture';
import { dayStrip, daySummaries, pointHoursFor } from './day-strip';

// Zurich in summer is UTC+2: 04:00Z is 06:00 local, the strip's first cell.
const at = (iso: string) => Date.parse(iso);
const hour = (iso: string, stars: number | 'hazard' | null) => ({ id: iso, validMs: at(iso), stars });

it('lays the selected local day out from 06 to 21, brackets runs of 3★ or more, and marks the selected hour', () => {
  const hours = [
    hour('2026-07-11T13:00:00Z', 5), // the day before
    hour('2026-07-12T03:00:00Z', 0), // 05:00 local, before the strip
    hour('2026-07-12T04:00:00Z', 0), hour('2026-07-12T09:00:00Z', 3), hour('2026-07-12T10:00:00Z', 4.5),
    hour('2026-07-12T11:00:00Z', 'hazard'), hour('2026-07-12T12:00:00Z', 3.5), hour('2026-07-12T19:00:00Z', null)
  ];
  const strip = dayStrip(hours, at('2026-07-12T10:00:00Z'), 'Europe/Zurich');
  expect(strip.cells).toHaveLength(16);
  expect(strip.cells[0]).toEqual({ id: '2026-07-12T04:00:00Z', stars: 0 });
  expect(strip.cells.map(cell => cell.stars).slice(5, 9)).toEqual([3, 4.5, 'hazard', 3.5]);
  expect(strip.cells[15]).toEqual({ id: '2026-07-12T19:00:00Z', stars: null });
  expect(strip.cells.filter(cell => cell.id !== null)).toHaveLength(6);
  expect(strip.selected).toBe(6);
  // A hazard hour breaks the window.
  expect(strip.windows).toEqual([[5, 6], [8, 8]]);
});

it('marks no cell for an hour off the strip, and leaves hours without a frame empty', () => {
  const strip = dayStrip([hour('2026-07-12T21:00:00Z', null)], at('2026-07-12T21:00:00Z'), 'Europe/Zurich');
  expect(strip.selected).toBe(-1);
  // 23:00: a key step starts past the last cell, so Left lands on 21.
  expect(strip.from).toBe(16);
  expect(dayStrip([], at('2026-07-12T02:00:00Z'), 'Europe/Zurich').from).toBe(-1);
  expect(strip.cells.every(cell => cell.id === null)).toBe(true);
  expect(strip.windows).toEqual([]);
});

it('retains individual hour marks without bridging 3-hourly cadence gaps, keeps intermediate cells pickable, and breaks on genuine gaps', () => {
  const STEP_3H = 3 * 3_600_000;
  const atHour = (h: number, stars: number | 'hazard' | null, stepMs = STEP_3H) => {
    const iso = `2026-07-12T${String(h).padStart(2, '0')}:00:00Z`;
    return { id: iso, validMs: at(iso), stars, stepMs };
  };
  // Full 3-hourly 4★ day in UTC (06, 09, 12, 15, 18, 21) -> individual hour marks, no continuous bridge across unevaluated hours.
  const fullDay = [6, 9, 12, 15, 18, 21].map(h => atHour(h, 4));
  const strip = dayStrip(fullDay, at('2026-07-12T12:00:00Z'), 'UTC');
  expect(strip.windows).toEqual([[0, 0], [3, 3], [6, 6], [9, 9], [12, 12], [15, 15]]);
  // Intermediate cells stay uncolored/empty (not mislabeled as hourly) while picks resolve within ±1h.
  expect(strip.cells[1]).toEqual({ id: null, stars: null });
  expect(strip.cells[2]).toEqual({ id: null, stars: null });
  expect(strip.picks[1]).toBe('2026-07-12T06:00:00Z');
  expect(strip.picks[2]).toBe('2026-07-12T09:00:00Z');
  expect(strip.picks[4]).toBe('2026-07-12T09:00:00Z');
  expect(strip.picks[5]).toBe('2026-07-12T12:00:00Z');

  // Genuine missing-frame gap in a 3-hourly day (12:00 dropped) leaves the gap unpickable and retains evaluated marks.
  const gapped = [6, 9, 15, 18].map(h => atHour(h, 4));
  const gapStrip = dayStrip(gapped, at('2026-07-12T09:00:00Z'), 'UTC');
  expect(gapStrip.windows).toEqual([[0, 0], [3, 3], [9, 9], [12, 12]]);
  expect(gapStrip.picks[6]).toBeNull();

  // Hazard in a 3-hourly day excludes that hour while retaining the evaluated surrounding marks.
  const hazardDay = [atHour(6, 4), atHour(9, 4), atHour(12, 'hazard'), atHour(15, 4), atHour(18, 4)];
  expect(dayStrip(hazardDay, at('2026-07-12T09:00:00Z'), 'UTC').windows).toEqual([[0, 0], [3, 3], [9, 9], [12, 12]]);

  // Missing hour on an hourly day (default 1h step) still breaks the window and stays unpickable.
  const hourlyGap = [atHour(9, 4, 3_600_000), atHour(12, 4, 3_600_000)];
  const hourlyStrip = dayStrip(hourlyGap, at('2026-07-12T09:00:00Z'), 'UTC');
  expect(hourlyStrip.windows).toEqual([[3, 3], [6, 6]]);
  expect(hourlyStrip.picks[4]).toBeNull();

  // Hourly -> 3-hourly transition (10, 11, 12 step=1 -> 15 step=3): consecutive hourly cells merge into [4, 6],
  // while the unevaluated 13..14 bridge breaks before the 15:00 mark [9, 9]; intermediate cells remain pickable.
  const transition = [atHour(10, 4, 3_600_000), atHour(11, 4, 3_600_000), atHour(12, 4, 3_600_000), atHour(15, 4, STEP_3H)];
  const transitionStrip = dayStrip(transition, at('2026-07-12T12:00:00Z'), 'UTC');
  expect(transitionStrip.windows).toEqual([[4, 6], [9, 9]]);
  expect(transitionStrip.picks[7]).toBe('2026-07-12T12:00:00Z');
  expect(transitionStrip.picks[8]).toBe('2026-07-12T15:00:00Z');
});

it('exposes valid numeric sliderValue over selectable frames, including night and empty strips', () => {
  const hours = [
    hour('2026-07-12T04:00:00Z', 1), // 06:00 local (selectable 0)
    hour('2026-07-12T07:00:00Z', 3), // 09:00 local (selectable 1)
    hour('2026-07-12T10:00:00Z', 4), // 12:00 local (selectable 2)
    hour('2026-07-12T16:00:00Z', 2)  // 18:00 local (selectable 3)
  ];
  const earlyNight = dayStrip(hours, at('2026-07-12T00:00:00Z'), 'Europe/Zurich'); // 02:00 local
  expect(earlyNight.selected).toBe(-1);
  expect(earlyNight.from).toBe(-1);
  expect(earlyNight.selectable).toHaveLength(4);
  expect(earlyNight.sliderValue).toBe(0);

  const midDay = dayStrip(hours, at('2026-07-12T10:00:00Z'), 'Europe/Zurich'); // 12:00 local
  expect(midDay.selected).toBe(6);
  expect(midDay.sliderValue).toBe(2);

  const lateNight = dayStrip(hours, at('2026-07-12T21:00:00Z'), 'Europe/Zurich'); // 23:00 local
  expect(lateNight.selected).toBe(-1);
  expect(lateNight.from).toBe(16);
  expect(lateNight.sliderValue).toBe(3);

  const empty = dayStrip([], at('2026-07-12T21:00:00Z'), 'Europe/Zurich');
  expect(empty.selectable).toEqual([]);
  expect(empty.sliderValue).toBe(0);
});

it('preserves minute-aware labels and ticks in fractional-offset zones like Asia/Kathmandu (+05:45)', () => {
  // Asia/Kathmandu is UTC+05:45: 00:00Z is 05:45 (before strip), 01:00Z is 06:45 (cell 0), ..., 16:00Z is 21:45 (cell 15).
  const hourly = Array.from({ length: 18 }, (_, h) =>
    hour(`2026-07-12T${String(h).padStart(2, '0')}:00:00Z`, h >= 4 && h <= 10 ? 4 : 1));
  const strip = dayStrip(hourly, at('2026-07-12T07:00:00Z'), 'Asia/Kathmandu'); // 12:45 local
  expect(strip.cells[0]?.id).toBe('2026-07-12T01:00:00Z');
  expect(strip.cells[3]?.id).toBe('2026-07-12T04:00:00Z');
  expect(strip.cells[6]?.id).toBe('2026-07-12T07:00:00Z');
  expect(strip.cells[15]?.id).toBe('2026-07-12T16:00:00Z');
  expect(strip.selected).toBe(6);
  expect(strip.sliderValue).toBe(6);
  expect(strip.ticks).toEqual([
    { at: 3.5, label: '9:45' },
    { at: 6.5, label: '12:45' },
    { at: 9.5, label: '15:45' },
    { at: 12.5, label: '18:45' }
  ]);

  // Night frame at 05:45 local (00:00Z) sits before cell 0 and still gets minute-aware ticks.
  const preDawn = dayStrip(hourly, at('2026-07-12T00:00:00Z'), 'Asia/Kathmandu');
  expect(preDawn.selected).toBe(-1);
  expect(preDawn.from).toBe(-1);
  expect(preDawn.sliderValue).toBe(0);
  expect(preDawn.ticks.map(t => t.label)).toEqual(['9:45', '12:45', '15:45', '18:45']);

  // Sparse 3-hourly frames in Asia/Kathmandu keep coarse neighbor picking and minute-aware ticks even on empty tick cells.
  const STEP_3H = 3 * 3_600_000;
  const coarse = [3, 6, 9, 12, 15].map(h => {
    const iso = `2026-07-12T${String(h).padStart(2, '0')}:00:00Z`;
    return { id: iso, validMs: at(iso), stars: 4 as const, stepMs: STEP_3H };
  });
  const coarseStrip = dayStrip(coarse, at('2026-07-12T06:00:00Z'), 'Asia/Kathmandu'); // 11:45 local (cell 5)
  expect(coarseStrip.selected).toBe(5);
  expect(coarseStrip.picks[3]).toBe('2026-07-12T03:00:00Z'); // 09:45 cell picks 08:45 neighbor
  expect(coarseStrip.picks[4]).toBe('2026-07-12T06:00:00Z'); // 10:45 cell picks 11:45 neighbor
  expect(coarseStrip.ticks.map(t => t.label)).toEqual(['9:45', '12:45', '15:45', '18:45']);
});

it('maps hours and minute-aware ticks accurately across spring-forward, fall-back, and 30-minute DST transitions', () => {
  // Europe/Zurich spring forward on 2026-03-29: 00:00Z is 01:00 CET, 01:00Z is 03:00 CEST, 04:00Z is 06:00 CEST.
  const springHours = [
    hour('2026-03-29T00:00:00Z', 0),
    hour('2026-03-29T01:00:00Z', 0),
    hour('2026-03-29T04:00:00Z', 2),
    hour('2026-03-29T07:00:00Z', 4),
    hour('2026-03-29T10:00:00Z', 4)
  ];
  const springNight = dayStrip(springHours, at('2026-03-29T00:00:00Z'), 'Europe/Zurich');
  expect(springNight.selected).toBe(-1);
  expect(springNight.sliderValue).toBe(0);
  expect(springNight.cells[0]?.id).toBe('2026-03-29T04:00:00Z');
  expect(springNight.cells[3]?.id).toBe('2026-03-29T07:00:00Z');
  expect(springNight.ticks.map(t => t.label)).toEqual(['9', '12', '15', '18']);

  // Europe/Zurich fall back on 2026-10-25: 00:00Z is 02:00 CEST, 01:00Z is 02:00 CET, 05:00Z is 06:00 CET.
  const fallHours = [
    hour('2026-10-25T00:00:00Z', 0),
    hour('2026-10-25T01:00:00Z', 0),
    hour('2026-10-25T05:00:00Z', 2),
    hour('2026-10-25T08:00:00Z', 4)
  ];
  const fallStrip = dayStrip(fallHours, at('2026-10-25T08:00:00Z'), 'Europe/Zurich');
  expect(fallStrip.cells[0]?.id).toBe('2026-10-25T05:00:00Z');
  expect(fallStrip.cells[3]?.id).toBe('2026-10-25T08:00:00Z');
  expect(fallStrip.selected).toBe(3);
  expect(fallStrip.sliderValue).toBe(1);
  expect(fallStrip.ticks.map(t => t.label)).toEqual(['9', '12', '15', '18']);

  // Australia/Lord_Howe 30-minute fall back on 2026-04-05 (+11:00 -> +10:30 at 02:00 local).
  // Even when selectedMs is at 00:00 (+11:00, integer offset before transition), daylight cells and ticks reflect +10:30.
  const lordHoweFall = [
    hour('2026-04-04T13:00:00Z', 0), // 00:00 +11:00
    hour('2026-04-04T20:00:00Z', 2), // 06:30 +10:30 (cell 0)
    hour('2026-04-04T23:00:00Z', 4), // 09:30 +10:30 (cell 3)
    hour('2026-04-05T02:00:00Z', 4)  // 12:30 +10:30 (cell 6)
  ];
  const lhFallStrip = dayStrip(lordHoweFall, at('2026-04-04T13:00:00Z'), 'Australia/Lord_Howe');
  expect(lhFallStrip.selected).toBe(-1);
  expect(lhFallStrip.sliderValue).toBe(0);
  expect(lhFallStrip.cells[0]?.id).toBe('2026-04-04T20:00:00Z');
  expect(lhFallStrip.cells[3]?.id).toBe('2026-04-04T23:00:00Z');
  expect(lhFallStrip.ticks.map(t => t.label)).toEqual(['9:30', '12:30', '15:30', '18:30']);

  // Australia/Lord_Howe 30-minute spring forward on 2026-10-04 (+10:30 -> +11:00 at 02:00 local).
  // Even when selectedMs is at 00:30 (+10:30 before transition), daylight ticks reflect +11:00.
  const lordHoweSpring = [
    hour('2026-10-03T14:00:00Z', 0), // 00:30 +10:30
    hour('2026-10-03T19:00:00Z', 2), // 06:00 +11:00 (cell 0)
    hour('2026-10-03T22:00:00Z', 4)  // 09:00 +11:00 (cell 3)
  ];
  const lhSpringStrip = dayStrip(lordHoweSpring, at('2026-10-03T14:00:00Z'), 'Australia/Lord_Howe');
  expect(lhSpringStrip.cells[0]?.id).toBe('2026-10-03T19:00:00Z');
  expect(lhSpringStrip.cells[3]?.id).toBe('2026-10-03T22:00:00Z');
  expect(lhSpringStrip.ticks.map(t => t.label)).toEqual(['9', '12', '15', '18']);
});

it('keeps the same checked window across a low or missing surface visibility hour', () => {
  const build = fixtureBuild();
  const frames = [10, 11, 12].map(h => ({
    ...starHour(4, 'climb', 0, { 'wind-gust-10m': 4, 'precip-rate': 0, 'cape-jkg': 10, 'storm-level': 0 }),
    id: `f0${h}`, validTime: `2026-07-12T${h}:00:00Z`
  }));
  const baseline = pointHoursFor({ layers: [], frames }, build);
  expect(dayStrip(baseline, Date.parse(frames[0]!.validTime), 'UTC').windows).toEqual([[4, 6]]);
  for (const visibility of [0, 800, 1480, 1486, 1499, 1500, 4951, 4999, 5000, 9999, 10000, null]) {
    const middle = frames[1]!;
    middle.layers.visibility = starHour(4, 'climb', 0, { visibility }).layers.visibility!;
    expect(pointHoursFor({ layers: [], frames }, build)).toEqual(baseline);
  }
});

it('maps loaded series frames into PointHour summaries with hazard and unchecked flags', () => {
  const build = fixtureBuild();
  const [f0, f1] = build.manifest.frames;
  const series = {
    frames: [
      { ...starHour(3.5, 'climb', 0), id: f0!.id, validTime: f0!.validTime, intervalStart: f0!.intervalStart, intervalEnd: f0!.intervalEnd },
      { ...starHour('hazard', 'storm', 0), id: f1!.id, validTime: f1!.validTime, intervalStart: f1!.intervalStart, intervalEnd: f1!.intervalEnd }
    ]
  } as unknown as PointSeries;
  const hours = pointHoursFor(series, build);
  expect(hours).toEqual([
    { id: f0!.id, validMs: Date.parse(f0!.validTime), stepMs: expect.any(Number), stars: 3.5, unchecked: true },
    { id: f1!.id, validMs: Date.parse(f1!.validTime), stepMs: expect.any(Number), stars: 'hazard', unchecked: true, warning: true }
  ]);
});

it('flags a rated hour the card marks with a storm (storm risk, a bolt, a storm nearby) for the Clock, and neither a clean nor a hazard hour', () => {
  const build = fixtureBuild();
  const frames = build.manifest.frames.slice(0, 5);
  const at = (i: number) => ({ id: frames[i]!.id, validTime: frames[i]!.validTime, intervalStart: frames[i]!.intervalStart, intervalEnd: frames[i]!.intervalEnd });
  const series = { frames: [
    { ...starHour(2, 'storms', 0, { 'cape-jkg': 1259, 'storm-level': 0 }), ...at(0) },
    { ...starHour(3, 'climb', 0, { 'storm-level': 1 }), ...at(1) },
    { ...starHour(3, 'climb', 0, { 'cape-jkg': 100, 'storm-level': 0 }), ...at(2) },
    { ...starHour('hazard', 'storm', 0, { 'storm-level': 3 }), ...at(3) },
    { ...starHour(3, 'climb', STAR_FLAG_STORM, { 'storm-level': 0 }), ...at(4) }
  ] } as unknown as PointSeries;
  expect(pointHoursFor(series, build).map(hour => hour.storm ?? false)).toEqual([true, true, false, false, true]);
});

it('sets hazard on mixed days in daySummaries while keeping the best clean peak and ignoring night hazards (#1938)', () => {
  const build = fixtureBuild();
  const day = '2026-07-12';
  const timeZone = 'Europe/Zurich';
  const dates = new Map([[day, siteDay(day, timeZone, { lat: 46.8, lon: 8.2 })]]);
  const h = (utcHour: number, stars: number | 'hazard' | null, extra: { warning?: boolean; unchecked?: boolean; caution?: 'gusts' } = {}) => {
    const iso = `${day}T${String(utcHour).padStart(2, '0')}:00:00Z`;
    return { id: iso, validMs: at(iso), stars, ...extra };
  };

  // All daylight hours hazard -> peak 'hazard', no bestId, hazard true.
  const allHazard = daySummaries([h(9, 'hazard'), h(12, 'hazard')], dates, timeZone, build).get(day)!;
  expect(allHazard).toMatchObject({ peak: 'hazard', bestId: null, unchecked: false, caution: false, hazard: true, n: 2 });

  // Hazard + clean 0★ hour -> peak 0, no bestId, hazard true.
  const hazardAndZero = daySummaries([h(9, 'hazard'), h(12, 0)], dates, timeZone, build).get(day)!;
  expect(hazardAndZero).toMatchObject({ peak: 0, bestId: null, unchecked: false, caution: false, hazard: true, n: 2 });

  // Hazard + clean 3★ hour -> keeps clean 3★ peak and bestId while flagging hazard.
  const hazardAndClean = daySummaries([h(9, 'hazard'), h(12, 3), h(15, 'hazard')], dates, timeZone, build).get(day)!;
  expect(hazardAndClean).toMatchObject({ peak: 3, bestId: `${day}T12:00:00Z`, unchecked: false, caution: false, hazard: true, n: 3 });

  // Warning-flagged rated hour (e.g. storm-ring) + clean 0★ -> hazard true, no peak jump.
  const warningAndZero = daySummaries([h(9, 1, { warning: true }), h(12, 0)], dates, timeZone, build).get(day)!;
  expect(warningAndZero).toMatchObject({ peak: 0, bestId: null, unchecked: false, caution: false, hazard: true, n: 2 });

  // Hazard + caution-only or unchecked-only rated hour -> preserves caution/unchecked peak alongside hazard.
  const hazardAndCaution = daySummaries([h(9, 'hazard'), h(12, 1, { caution: 'gusts' })], dates, timeZone, build).get(day)!;
  expect(hazardAndCaution).toMatchObject({ peak: 1, bestId: `${day}T12:00:00Z`, unchecked: false, caution: true, hazard: true, n: 2 });

  const hazardAndUnchecked = daySummaries([h(9, 'hazard'), h(12, 2, { unchecked: true })], dates, timeZone, build).get(day)!;
  expect(hazardAndUnchecked).toMatchObject({ peak: 2, bestId: `${day}T12:00:00Z`, unchecked: true, caution: false, hazard: true, n: 2 });

  // All clean 0★ -> hazard false.
  const cleanZero = daySummaries([h(9, 0), h(12, 0)], dates, timeZone, build).get(day)!;
  expect(cleanZero).toMatchObject({ peak: 0, bestId: null, unchecked: false, caution: false, hazard: false, n: 2 });

  // Hazard outside daylight (01:00Z = 03:00 CEST, night) stays out.
  const nightHazardOnly = daySummaries([h(1, 'hazard'), h(12, 3)], dates, timeZone, build).get(day)!;
  expect(nightHazardOnly).toMatchObject({ peak: 3, bestId: `${day}T12:00:00Z`, unchecked: false, caution: false, hazard: false, n: 1 });

  // Null build returns an empty map.
  expect(daySummaries([h(12, 3)], dates, timeZone, null).size).toBe(0);
});
