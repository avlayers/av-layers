import { expect, it } from 'vitest';
import { pointCardValues, type PinnedBuild, type PointFrame } from '@av/client';
import { KPH_PER_MPS } from '@av/contracts/units';
import { sky } from '@av/charts';
import { REAL_DAYS } from '../../air/test/skies.ts';
import { fixtureProfileBuild, outlookPointBuild } from '~tests/client-point-fixture.ts';
import { add, fixture, forecastOf, frameOf, merged, point, recorded } from '~tests/windgram-harness.ts';
import { UNKNOWN_AIRSPACE, type ChartAirspace } from './airspace-limit.ts';
import { createPointView, launchVerdict } from './view.ts';

type ViewInput = Parameters<ReturnType<typeof createPointView>>[0];
const TIME_ZONE = 'America/New_York';
/** The view of `frames` on the first day of the run, seen at midnight of that day. */
function viewer(build: PinnedBuild, frames: readonly PointFrame[], timeZone = TIME_ZONE) {
  const start = build.manifest.frames[0]!.validTime, make = createPointView(build, point, timeZone, Date.parse(start));
  const { hours } = forecastOf(build, point, frames, { timeZone });
  const dates = [...new Set(hours.map(({ validAt }) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(validAt))))];
  return (over: Partial<ViewInput> = {}) => make({
    loaded: new Map(frames.map(frame => [frame.id, frame])), isSettled: () => true, loading: false, hours, units: 'metric', launch: null, airspace: [],
    relief: null, above: false, bestDay: null, shown: [dates[0]!, dates.at(-1)!], ...over,
  });
}
const drawn = (view: ReturnType<ReturnType<typeof viewer>>, t: number, from: number, span: 1 | 2 | 3 = 1) => {
  const { still, now } = sky(view, { t, z: view.spot.alt, w: 390, h: 340, open: 1, shown: { from, span }, change: null });
  return { still, now, texts: [...(still + now).matchAll(/<text[^>]*>([^<]*)/g)].map(([, text]) => text!) };
};

it.each(REAL_DAYS)('has the card\'s top of lift, climb and wind at every hour of $title', ({ id }) => {
  const { hours } = recorded(id).forecast, base = fixtureProfileBuild({ frameHours: hours.map((_, i) => 10 + i) });
  const build = { ...base, manifest: { ...base.manifest, model: recorded(id).forecast.model } } as PinnedBuild;
  const frames = hours.map((hour, i) => frameOf(hour, build.manifest.frames[i]!)), view = viewer(build, frames)();
  for (const frame of frames) {
    const t = view.timeOf(frame.validTime), { lift } = view.hourAt(t)!, card = pointCardValues(frame, build);
    // Null where the card has none. The recorded cloud bases are rounded to a metre.
    if (card.liftMslM === null) expect(lift.top, frame.id).toBeNull();
    else expect(Math.abs(lift.top! - card.liftMslM), frame.id).toBeLessThanOrEqual(1);
    // Where the card has no climb, the charts tell none, 0, from unknown, null.
    if (card.climbMps === null) expect(lift.climb, frame.id).toBe(frame.layers['thermal-velocity']!.value === null && !card.noLift ? null : 0);
    else expect(lift.climb, frame.id).toBeCloseTo(card.climbMps, 2);
    const { wind, gust } = view.launchWind(t);
    expect(wind?.speed ?? null).toBeCloseTo(card.windMps!, 9);
    expect(Math.max(gust ?? 0, wind!.speed)).toBeCloseTo(card.gustMps ?? wind!.speed, 9);
  }
});

it('takes the dial\'s limits for wind and gusts on the ground, on raw values', () => {
  const kmh = (value: number) => value / KPH_PER_MPS;
  expect([27.9, 28].map(wind => launchVerdict(kmh(wind), null))).toEqual(['ok', 'no']);
  expect([29, 30, 35, 36].map(gust => launchVerdict(kmh(10), kmh(gust)))).toEqual(['ok', 'care', 'care', 'no']);
});

it('tells an hour that loads from one that failed, is missing or has no lift', () => {
  const { build, sample, profile } = fixture([14, 15, 16, 17]), frames = merged({ sample, profile }), [first, second] = frames;
  Object.assign(second!.layers['usable-lift-msl']!, { value: null, status: 'no-usable-lift' });
  Object.assign(second!.layers['usable-lift-agl']!, { value: 0, status: 'no-usable-lift' });
  const view = viewer(build, [first!, second!]), at = (over: Partial<ViewInput>) => frames.map(({ validTime }) => {
    const seen = view(over);
    return seen.hourAt(seen.timeOf(validTime));
  });
  expect(at({ loading: true }).map(hour => hour && hour.lift.climb !== 0)).toEqual([true, false, undefined, undefined]);
  expect(at({ loading: false }).slice(2)).toEqual([null, null]);
  // A frame without its profile is not drawn before the profile has settled.
  expect(at({ loading: true, isSettled: frame => frame !== first })[0]).toBeUndefined();
  expect(at({ loading: false, isSettled: frame => frame !== first })[0]).not.toBeNull();
  expect(view().hourAt(-50)).toBeNull();
});

it('gives each frame one hour, and snaps a time between two frames to one of them', () => {
  const { build, sample, profile } = fixture([12, 15, 18, 21]), view = viewer(build, merged({ sample, profile }))();
  for (const { id, validTime } of build.manifest.frames) expect(view.frameAt(view.timeOf(validTime))).toBe(id);
  const [first, second] = build.manifest.frames.map(({ validTime }) => view.timeOf(validTime));
  expect([0, 1, 2, 3].map(step => view.snap(first! + step))).toEqual([first, first, second, second]);
});

it('keeps the hours of the clock on the day it changes', () => {
  // 1 November 2026 has 25 hours in New York: f053 and f054 are both 01:00, f063 is 10:00 and f067 14:00.
  const { build, sample, profile } = fixture([42, 53, 54, 63, 67]), view = viewer(build, merged({ sample, profile }))();
  const [day] = [view.dayNumber('2026-11-01')], hourOf = (i: number) => view.timeOf(build.manifest.frames[i]!.validTime) - day * 24;
  expect([hourOf(3), hourOf(4)]).toEqual([10, 14]);
  expect([view.frameAt(day * 24 + 10), view.frameAt(day * 24 + 14)]).toEqual(['f063', 'f067']);
});

it('rounds the climb of an outlook day coarsely with ~, and that of a map day not', () => {
  const build = outlookPointBuild(), frames = build.manifest.frames.map(frame => {
    const hour = recorded('alice-springs').forecast.hours.find(({ thermalVelocityMps }) => (thermalVelocityMps ?? 0) > 2)!;
    return frameOf(hour, frame);
  });
  const view = viewer(build, frames)(), of = (date: string) => view.dayNumber(date);
  const map = of('2026-10-31'), outlook = of('2026-11-04');
  const noon = (day: number) => view.snap(day * 24 + 13);
  expect([map, outlook].map(day => view.hourAt(noon(day))!.rough)).toEqual([null, 'outlook']);
  /** Climb rates: with tenths, or whole ones after ~. */
  const climbs = (day: number, span: 1 | 2) => new Set(drawn(view, noon(day), day, span).texts.filter(text => /^(\d\.\d|~\d)$/.test(text)));
  for (const span of [1, 2] as const) {
    expect(climbs(map, span)).toEqual(new Set([view.format.climb(view.hourAt(noon(map))!.lift.climb!)]));
    expect(climbs(outlook, span)).toEqual(new Set([view.format.roughClimb(view.hourAt(noon(outlook))!.lift.climb!)]));
  }
});

it('stands a point that is no launch on level ground, and a launch on its own height, also below the ground of the model', () => {
  const { build, sample, profile } = fixture([14, 15, 16]), frames = merged({ sample, profile });
  for (const frame of frames) add(frame, { 'wind-10m-u': 3, 'wind-10m-v': 4 });
  const view = viewer(build, frames), field = view(), t = field.timeOf(build.manifest.frames[1]!.validTime);
  // The model's ground is at 1,500 m.
  expect([field.spot.alt, field.spot.flat, field.spot.kind, field.spot.sectors]).toEqual([1500, true, 'pin', []]);
  for (const altitude of [900, 2100]) {
    const launch = view({ launch: { name: 'Ridge', altitude, wind: 0b10 } });
    expect([launch.spot.alt, launch.spot.flat, launch.spot.sectors[0]]).toEqual([altitude, false, 2]);
    expect(launch.place.launch).toBe(altitude);
    const { still, now } = drawn(launch, t, 0);
    expect(still + now).not.toMatch(/NaN|Infinity|undefined/);
    // Its wind is the one at 10 m, as on the card, wherever its height is.
    expect(launch.launchWind(t).wind!.speed).toBeCloseTo(5, 9);
  }
  // Without directions the launch keeps its height, and on level ground it is a tow field: its heights count from it, like its scale.
  const tow = { name: 'Tow', altitude: 900 };
  expect(view({ launch: tow }).spot).toMatchObject({ name: 'Tow', alt: 900, flat: true });
  const ground = view({ launch: tow, relief: { at: () => 900 } }), shownTop = ground.format.heightFrom(ground.hourAt(t)!.lift.top!, 900);
  expect([ground.from, field.from, view({ above: true }).from]).toEqual([900, null, 1500]);
  expect(drawn(ground, t, 0).texts).toContain(shownTop);
});

it('paints a day once for the same frames, whatever hour, airspace or units change', () => {
  const { build, sample, profile } = fixture([14, 15, 16]), frames = merged({ sample, profile }), view = viewer(build, frames);
  const first = view(), day = first.airOn(0);
  expect(view({ above: true, units: 'imperial', airspace: [UNKNOWN_AIRSPACE], loading: true }).airOn(0)).toBe(day);
  expect(view({ loaded: new Map(frames.slice(1).map(frame => [frame.id, frame])) }).airOn(0)).not.toBe(day);
});

it('draws a flight level at one height for all days shown, never smaller than published', () => {
  const { build, sample, profile } = fixture([14, 16, 38, 40]), frames = merged({ sample, profile }), level = 75;
  // The second day is warmer, so its flight levels are higher.
  for (const frame of frames.slice(2)) frame.profile = { ...frame.profile!, levels: frame.profile!.levels.map(at => ({ ...at, heightM: at.heightM! + 100 })) };
  const limit = { m: 2286, fl: level, text: 'FL75' };
  const airspace: readonly ChartAirspace[] = [
    { tag: 'TMA', kind: 'ctl', cls: 'D', floor: limit, ceiling: null }, { tag: 'R 1', name: 'Range', kind: 'nogo', cls: '', floor: null, ceiling: limit },
  ];
  const view = viewer(build, frames), zones = (over: Partial<ViewInput>) => view({ airspace, ...over }).zones.map(({ floor, ceiling }) => [floor.metres, ceiling.metres]);
  const [day, next] = ['2026-10-30', '2026-10-31'];
  const [[first], [, one]] = zones({ shown: [day, day] }) as [[number], [number, number]];
  const [[second], [, two]] = zones({ shown: [next, next] }) as [[number], [number, number]];
  expect(second - first).toBeCloseTo(100, 6);
  expect(two - one).toBeCloseTo(100, 6);
  expect(zones({ shown: [day, next] })).toEqual([[first, Infinity], [0, two]]);
  const both = view({ airspace }).zones;
  expect(both.map(({ name, floor, ceiling }) => [name, floor.level, ceiling.level])).toEqual([['TMA', level, undefined], ['Range', undefined, level]]);
});

it('tells airspace that did not load from none', () => {
  const { build, sample, profile } = fixture([14, 15]), view = viewer(build, merged({ sample, profile }));
  expect([view().isAirspaceUnknown, view({ airspace: [UNKNOWN_AIRSPACE] }).isAirspaceUnknown]).toEqual([false, true]);
  expect(view({ airspace: [UNKNOWN_AIRSPACE] }).zones).toEqual([]);
});
