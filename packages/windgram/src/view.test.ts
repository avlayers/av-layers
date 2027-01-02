import { expect, it } from 'vitest';
import { pointCardValues, type PinnedBuild, type PointFrame } from '@av/client';
import { KPH_PER_MPS } from '@av/contracts/units';
import { read } from '@av/air';
import { heightAt, sky, windBetween } from '@av/charts';
import { hourFrom } from '@av/feed/hour';
import { drawingText, type DrawingParts } from '@av/sky/svg';
import { REAL_DAYS } from '../../air/test/skies.ts';
import { fixtureProfileBuild, hourlyOutlookPointBuild, outlookPointBuild } from '~tests/client-point-fixture.ts';
import { add, fixture, forecastOf, frameOf, merged, point, recorded } from '~tests/windgram-harness.ts';
import { UNKNOWN_AIRSPACE, type ChartAirspace } from './airspace-limit.ts';
import { createPointView, launchVerdict, type ChartLaunch } from './view.ts';

type ViewInput = Parameters<ReturnType<typeof createPointView>>[0];
const TIME_ZONE = 'America/New_York';
/** The view of `frames` on the first day of the run, seen at midnight of that day. */
function viewer(build: PinnedBuild, frames: readonly PointFrame[], timeZone = TIME_ZONE) {
  const start = build.manifest.frames[0]!.validTime, make = createPointView(build, point, timeZone, Date.parse(start));
  const { hours } = forecastOf(build, point, frames, { timeZone });
  const dates = [...new Set(hours.map(({ validAt }) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(validAt))))];
  return (over: Partial<ViewInput> = {}) => make({
    loaded: new Map(frames.map(frame => [frame.id, frame])), isSettled: () => true, loading: false, hours, units: 'metric', launch: null, airspace: [],
    relief: null, above: false, bestDay: null, changes: new Map(), shown: [dates[0]!, dates.at(-1)!], ...over,
  });
}
/** A drawing as text; none is empty. */
const asText = (art: DrawingParts | null): string => (art ? drawingText(art) : '');
const drawn = (view: ReturnType<ReturnType<typeof viewer>>, t: number, from: number, span: 1 | 2 | 3 = 1) => {
  const art = sky(view, { t, z: view.spot.alt, w: 390, h: 340, open: 1, shown: { from, span }, change: null });
  const [still, now] = [asText(art.still), asText(art.now)];
  return { still, now, texts: [...(still + now).matchAll(/<text[^>]*>([^<]*)/g)].map(([, text]) => text!) };
};

it.each(REAL_DAYS)('has the card\'s top of lift, climb and wind at every hour of $title', ({ id }) => {
  const { hours } = recorded(id).forecast, base = fixtureProfileBuild({ frameHours: hours.map((_, i) => 10 + i) });
  const build = { ...base, manifest: { ...base.manifest, model: recorded(id).forecast.model } } as PinnedBuild;
  const frames = hours.map((hour, i) => frameOf(hour, build.manifest.frames[i]!)), view = viewer(build, frames)();
  for (const frame of frames) {
    const t = view.timeOf(frame.validTime), { lift } = view.hourAt(t)!, card = pointCardValues(frame, build), shown = view.factsAt(t)!;
    // Null where the card has none. The recorded cloud bases are rounded to a metre.
    if (card.liftMslM === null) expect(lift.top, frame.id).toBeNull();
    else expect(Math.abs(lift.top! - card.liftMslM), frame.id).toBeLessThanOrEqual(1);
    // The drawn top is that of the card too: no cloud layer, storm or weak climb changes it.
    expect(shown.top, frame.id).toBe(card.climbMps === null ? null : lift.top);
    if (card.climbMps !== null && view.hours.includes(t) && !shown.storm) expect(drawn(view, t, 0).texts, frame.id).toContain(view.format.heightFrom(lift.top!, view.from));
    // Where the card has no climb, the charts tell none, 0, from unknown, null.
    if (card.climbMps === null) expect(lift.climb, frame.id).toBe(frame.layers['thermal-velocity']!.value === null && !card.noLift ? null : 0);
    else expect(lift.climb, frame.id).toBeCloseTo(card.climbMps, 2);
    const { wind, gust } = view.launchWind(t);
    expect(wind?.speed ?? null).toBeCloseTo(card.windMps!, 9);
    if (card.gustMps === null) expect(gust).toBeNull();
    else expect(gust).toBeCloseTo(card.gustMps, 9);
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

it('draws the days past the hourly map as outlook when the map goes on into them (#1546)', () => {
  const build = hourlyOutlookPointBuild();
  build.manifest.mapFrameCount = 103;
  const hour = recorded('alice-springs').forecast.hours.find(({ thermalVelocityMps }) => (thermalVelocityMps ?? 0) > 2)!;
  const view = viewer(build, build.manifest.frames.map(frame => frameOf(hour, frame)))();
  const at = (index: number) => view.snap(view.timeOf(build.manifest.frames[index]!.validTime));
  expect([at(30), at(90)].map(t => view.hourAt(t)!.rough)).toEqual([null, 'outlook']);
});

it('rounds the climb and the top of an outlook day coarsely with ~, and that of a map day not, with the wind at launch of the card', () => {
  const build = outlookPointBuild(), frames = build.manifest.frames.map(frame => {
    const hour = recorded('alice-springs').forecast.hours.find(({ thermalVelocityMps }) => (thermalVelocityMps ?? 0) > 2)!;
    const made = frameOf(hour, frame);
    add(made, { 'wind-10m-u': -3, 'wind-10m-v': 0, 'wind-gust-10m': 7 });
    return made;
  });
  const view = viewer(build, frames)(), of = (date: string) => view.dayNumber(date);
  const map = of('2026-10-31'), outlook = of('2026-11-04');
  const noon = (day: number) => view.snap(day * 24 + 13);
  expect([map, outlook].map(day => view.hourAt(noon(day))!.rough)).toEqual([null, 'outlook']);
  /** Climb rates: with tenths, or whole ones after ~. */
  const climbs = (day: number, span: 1 | 2) => new Set(drawn(view, noon(day), day, span).texts.filter(text => /^(\d\.\d|~\d)$/.test(text)));
  for (const span of [1, 2] as const) {
    expect(climbs(map, span)).toEqual(new Set([view.format.climb(view.hourAt(noon(map))!.lift.climb!)]));
    expect(climbs(outlook, span)).toEqual(new Set([`~${Math.round(view.hourAt(noon(outlook))!.lift.climb!)}`]));
    // The top of the lift too, on 250 m.
    const top = (day: number) => view.hourAt(noon(day))!.lift.top!;
    expect(drawn(view, noon(map), map, span).texts).toContain(view.format.heightFrom(top(map), view.from));
    expect(drawn(view, noon(outlook), outlook, span).texts).toContain(`~${Math.round(top(outlook) / 250) * 250}`);
    // 10.8 km/h with gusts of 25.2, on one day beside the time line.
    if (span === 1) expect(drawn(view, noon(outlook), outlook).now).toMatch(/>11<tspan[^>]*>26</);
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

it('judges rain, sleet or snow at the launch, and paints its day again at another height', () => {
  const { build, sample, profile } = fixture([14, 15, 16]), frames = merged({ sample, profile });
  // 0.5 °C at the model's ground at 1,500 m, under air that cools 10 K/km: snow there, rain 600 m below.
  for (const frame of frames) {
    add(frame, { 'precip-rate': 2, 'sfc-temp-c': 0.5, 'sfc-dewpoint-c': 0 });
    frame.profile = { ...frame.profile!, levels: frame.profile!.levels.map(at => ({ ...at, temperatureC: 0.5 - (at.heightM! - 1500) / 100, dewPointC: -(at.heightM! - 1500) / 100 })) };
  }
  const view = viewer(build, frames), at = (altitude: number) => view({ launch: { name: 'Ridge', altitude, wind: 0b10 } });
  const low = at(900), t = low.timeOf(build.manifest.frames[1]!.validTime), day = Math.floor(t / 24);
  const falls = (shown: ReturnType<typeof at>) => shown.airOn(day).features.flatMap(feature => (feature.kind === 'rain' || feature.kind === 'snow' ? [feature.kind] : []));
  expect([read(low.hourAt(t)!).precipitation?.kind, low.airAt(t).precipitation?.kind, low.dayWith(t)]).toEqual(['snow', 'rain', low.airOn(day)]);
  expect(falls(low)).toContain('rain');
  // On the model's ground the day is painted again, as the model's.
  const high = at(1500);
  expect(high.airOn(day)).not.toBe(low.airOn(day));
  expect([high.airAt(t).precipitation?.kind, falls(high)]).toEqual(['snow', expect.not.arrayContaining(['rain'])]);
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

it('holds the lift at the ceiling of the card where the cloud limits of the cell are lower, and leaves the clouds at the base of the forecast', () => {
  const { hours, model } = recorded('roldanillo').forecast, build = { ...fixtureProfileBuild({ frameHours: hours.map((_, i) => 10 + i) }) };
  const frames = hours.map((hour, i) => frameOf(hour, build.manifest.frames[i]!)).map(frame => ({ ...frame, derived: { ...frame.derived!, effectiveCloudLimitM: 1700, mixedLayerLclM: 1600 } }));
  const view = viewer({ ...build, manifest: { ...build.manifest, model } } as PinnedBuild, frames)();
  const shown = frames.flatMap(frame => {
    const card = pointCardValues(frame, build), { lift } = view.hourAt(view.timeOf(frame.validTime))!;
    return card.climbMps === null ? [] : [{ card: card.liftMslM!, top: lift.top!, cloud: lift, served: hourFrom({ now: frame, next: frame }, build, { at: Date.parse(frame.validTime), hour: 12, validAt: 0, rough: null })!.lift }];
  });
  expect(shown.some(({ card }) => card > 1750)).toBe(true);
  expect(shown.some(({ card, cloud }) => cloud.clouds !== 'none' && cloud.base! < card - 50)).toBe(true);
  for (const { card, top, cloud, served } of shown) {
    expect(top).toBe(card);
    expect([cloud.clouds, cloud.base, cloud.cloudTop]).toEqual([served.clouds, served.base, served.cloudTop]);
  }
});

it('has no lift where that of the model ends below the point', () => {
  const build = outlookPointBuild(), source = recorded('alice-springs').forecast.hours.find(({ thermalVelocityMps }) => (thermalVelocityMps ?? 0) > 2)!;
  const at = (fineTerrainM: number) => {
    const frames = build.manifest.frames.map(frame => frameOf(source, frame)), unavailable = { value: null, status: 'unavailable' };
    for (const { layers } of frames) for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) Object.assign(layers[layer]!, unavailable);
    const { hours } = forecastOf(build, point, frames, { timeZone: TIME_ZONE });
    const view = viewer(build, frames)({ hours: hours.map(hour => ({ ...hour, fineTerrainM })) });
    return view.hourAt(view.snap(view.dayNumber('2026-11-04') * 24 + 13))!.lift;
  };
  const low = at(source.modelTerrainM!), high = at(low.top! + 40);
  expect(low.climb).toBeGreaterThan(0);
  expect([high.top, high.climb]).toEqual([null, 0]);
});

it('selects only hours that are drawn, also where a frame three hours wide is centred on another', () => {
  // 3-hourly frames at 05:00, 08:00 … in New York, whose days are drawn from 06:00 or 07:00.
  const { build, sample, profile } = fixture([9, 12, 15, 18, 21, 24, 27, 30, 33]), view = viewer(build, merged({ sample, profile }))();
  const { hours } = view, frames = build.manifest.frames.map(({ validTime }) => view.timeOf(validTime));
  const drawnFrames = frames.filter(t => hours.includes(((t % 24) + 24) % 24));
  for (const t of hours.map(hour => Math.floor(drawnFrames[0]! / 24) * 24 + hour)) expect(drawnFrames).toContain(view.snap(t));
  // An hour of the night keeps the frame of its own.
  expect(view.snap(frames.find(t => !drawnFrames.includes(t))!)).toBe(frames.find(t => !drawnFrames.includes(t)));
});

it('writes the time of the forecast where the clock is at a half or three quarters, with the rain of that frame', () => {
  const { build, sample, profile } = fixture([4, 5, 6, 7, 8]), frames = merged({ sample, profile });
  frames.forEach((frame, i) => add(frame, { 'precip-rate': i, 'wind-gust-10m': 10 + i }));
  for (const [zone, minutes] of [['Asia/Kolkata', '30'], ['Asia/Kathmandu', '45'], ['America/New_York', '00']] as const) {
    const view = viewer(build, frames, zone)();
    frames.forEach((frame, i) => {
      const t = view.timeOf(frame.validTime), local = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' }).format(new Date(frame.validTime));
      expect(local).toMatch(new RegExp(`:${minutes}$`));
      expect(view.clockText(t)).toBe(local);
      expect([view.hourAt(t)!.rain, view.hourAt(t)!.gust]).toEqual([i, 10 + i]);
      expect(view.frameAt(t)).toBe(frame.id);
    });
  }
});

it('draws the ceiling of the card under a closed layer of cloud, and a climb too weak for v2', () => {
  const { build, sample, profile } = fixture([14, 15, 16]), frames = merged({ sample, profile });
  // Saturated air from 300 m above the ground on.
  for (const frame of frames) frame.profile = { ...frame.profile!, levels: frame.profile!.levels.map(level => ({ ...level, dewPointC: level.temperatureC })) };
  for (const frame of frames) add(frame, { 'cloud-cover-low': 100, 'cloud-cover-total': 100, 'thermal-velocity': 0.65 });
  const view = viewer(build, frames)(), t = view.timeOf(frames[1]!.validTime), card = pointCardValues(frames[1]!, build);
  const { air, top, climb } = view.factsAt(t)!;
  expect(air.decks.some(({ lo, cover }) => cover > 0.9 && lo < card.liftMslM!)).toBe(true);
  expect(card.climbMps).toBeLessThan(0.35);
  expect([top, climb]).toEqual([card.liftMslM, card.climbMps]);
});

it('draws no wind below the ground of the model, and that on the ground also on level ground', () => {
  const { build, sample, profile } = fixture([14, 15, 16]), frames = merged({ sample, profile });
  for (const frame of frames) add(frame, { 'wind-10m-u': -3, 'wind-10m-v': 0, 'wind-gust-10m': 11 });
  const chips = (launch: ChartLaunch | null, relief: ViewInput['relief'] = null, h = 340) => {
    const view = viewer(build, frames)({ launch, relief }), t = view.timeOf(frames[1]!.validTime), now = asText(sky(view, { t, z: view.spot.alt, w: 390, h, open: 1, shown: { from: 0, span: 1 }, change: null }).now);
    const paper = [...now.matchAll(/translate\(([\d.]+),? ([\d.]+)\)[^>]*><path class="wind-arrow/g)].map(([, , y]) => Number(y));
    return { heights: paper.map(y => heightAt(view, y, h)), now, view, t };
  };
  // The model's ground is at 1,500 m, the valley and the launch are 500 m lower.
  const low = chips({ name: 'Low', altitude: 1000, wind: 0b10 });
  const aloft = low.heights.filter(z => Math.abs(z - 1000) > 60);
  expect(aloft.length).toBeGreaterThan(0);
  expect(Math.min(...aloft)).toBeGreaterThan(1440);
  // 10.8 km/h, gusts 39.6.
  const field = chips(null);
  for (const { now } of [low, field]) expect(now).toMatch(/>11<.*>40</);
  // A tow field without directions: the wind 50 m above it matters, and always has a chip, also where the picture is low.
  const { view, t, now } = chips({ name: 'Tow', altitude: 1500 }, { at: () => 1500 }, 200);
  expect([...now.matchAll(/class="on-plate"[^>]*>([^<]*)/g)].map(([, speed]) => speed)).toContain(view.format.wind(windBetween(view, view.spot.alt + 50, t)!.speed));
});
