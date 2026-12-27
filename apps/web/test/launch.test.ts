/** The pages of a launch against forecasts with known values. */
import { describe, expect, it } from 'vitest';
import { blank, LOADING, mapReading, ready, unserved, valueOf, type Choice, type Feed, type Run } from '@av/feed';
import { IMPERIAL, kmh, METRIC, type Verdict } from '@av/pilot';
import type { Hour } from '@av/sky';
import { mix } from '@av/sky/math';
import { blow, QUIET } from '../../../packages/pilot/test/noon.ts';
import { assess, assessAll, assessDay, assessSeen } from '../src/core/assessment.ts';
import { viewBars } from '../src/core/bars.ts';
import { hourAt } from '../src/core/forecast.ts';
import { limitsNow } from '../src/core/limits.ts';
import { act } from '../src/core/run.ts';
import { S } from '../src/core/state.ts';
import { dayHours, firstHour } from '../src/core/time.ts';
import { momentOf } from '../src/paint/moment.ts';
import { cameraAt, stripAt } from '../src/paint/sky/camera.ts';
import {
  changed,
  eachHour,
  feed,
  find,
  findAll,
  go,
  has,
  headMark,
  meteogramRows,
  namesOf,
  NOON,
  open,
  pass,
  settle,
  textOf,
  textsOf,
  use,
  withHours
} from './app.ts';
import { SEEGRUBE, TOW_FIELD } from './screens.ts';
import { calm, calmWeek, STORM, type Weather } from './weather.ts';

/** The meteogram of a week in which every hour has this weather. */
async function rowsIn(weather: Weather | ((hour: Hour) => Weather)): Promise<Readonly<Record<string, string>>> {
  use(eachHour(hour => calm(hour, typeof weather === 'function' ? weather(hour) : weather)));
  await open('open:elfer', 'page:meteogram');
  return meteogramRows();
}

describe('the verdict', () => {
  it('is the same on the page, on the map, in a list and on the time bar', async () => {
    const verdictsIn = async (weather: Weather): Promise<ReadonlySet<Verdict | string | undefined>> => {
      use(calmWeek(weather));
      await open('open:elfer');
      const spot = S.site!;
      const calls = [assess(spot, NOON), assessSeen(spot, NOON), assessAll([spot])[0]!].map(({ call }) => call.verdict);
      const head = headMark();
      await go('close');
      return new Set([...calls, head, valueOf(viewBars(0))![NOON - firstHour()]!.verdict]);
    };
    expect(await verdictsIn({ speed: 0 })).toEqual(new Set(['ok']));
    expect(await verdictsIn({ speed: 60 })).toEqual(new Set(['no']));
    expect(await verdictsIn(STORM)).toEqual(new Set(['no']));
  });
  it('stays the one of the mark on the map if the forecast of the launch does not load', async () => {
    use(changed({ week: () => blank('failed') }, calmWeek(STORM)));
    await open('open:elfer');
    expect(headMark()).toBe('no');
  });
});

describe('the meteogram', () => {
  const [LAUNCH, ALOFT, RAIN] = ['Wind at launch', 'Wind aloft or lee', 'Rain and thunderstorms'] as const;
  it('has the gusts of every hour, the ones of the open hour on the time line', async () => {
    await open('open:elfer', 'page:meteogram');
    const gusts = assessDay(S.site!, 0).filter(({ facts }) => facts?.gust != null);
    const [beside, onLine] = ['.number[data-second]', '.on-plate[data-size=xs]'].map(kind =>
      findAll(`[data-section=meteogram] ${kind}`)
    );
    expect([gusts.length > 10, beside!.length, onLine!.length]).toEqual([true, gusts.length - 1, 1]);
  });
  it('has the value that decided a check in its row', async () => {
    expect(await rowsIn({ speed: 12, gust: kmh(18) })).toMatchObject({ [LAUNCH]: '12, gusts 18, in limits' });
    expect(await rowsIn({ speed: 12, gust: kmh(50) })).toMatchObject({ [LAUNCH]: '12, gusts 50, no-go' });
    expect(await rowsIn({ risks: { ...QUIET, wind: 2 } })).toMatchObject({ [ALOFT]: 'strong wind aloft, no-go' });
    expect(await rowsIn({ risks: { ...QUIET, gust: 2 } })).toMatchObject({ [LAUNCH]: 'gusts nearby, no-go' });
    /* a storm, not the rain that comes with it */
    expect(await rowsIn({ rain: 8 })).toMatchObject({ [RAIN]: '8.0, no-go' });
    expect(await rowsIn(STORM)).toMatchObject({ [RAIN]: 'storm, no-go' });
  });
  it('has the wind of the ridge for a launch in the lee', async () => {
    await open('open:elfer');
    const ground = S.site!.alt;
    const windy = ({ levels }: Hour): Weather => ({
      ground: ground + 600,
      levels: levels.map(level => ({
        ...level,
        ...blow(...((level.z > ground + 1100 ? [225, 40] : [45, 3]) as [number, number]))
      }))
    });
    expect(await rowsIn(windy)).toMatchObject({ [ALOFT]: '40, no-go' });
  });
  it('has rows for poor visibility, darkness and a closed launch only then', async () => {
    const SIGHT = 'Surface visibility, km';
    expect(await rowsIn({ sight: 12_000 })).not.toHaveProperty(SIGHT);
    expect(await rowsIn({ sight: 3200 })).toMatchObject({ [SIGHT]: '3, marginal' });
    expect(await rowsIn(({ at }) => ({ at: at + 9 * 3_600_000 }))).toMatchObject({ Daylight: 'night, no-go' });
    S.site = { ...S.site!, id: 'elfer-closed', closed: true };
    await settle();
    expect(meteogramRows()).toMatchObject({ 'Closed to PG': 'no-go' });
  });
  it('has the limit for gusts at the top of a bar with such gusts', async () => {
    await rowsIn({ speed: limitsNow().gust * 3.6, gust: limitsNow().gust });
    const [, limit] = /M[\d.]+ ([\d.]+)/.exec(find('.limit-line').getAttribute('d')!)!;
    expect(Number(limit)).toBeCloseTo(Number(find('.wind-bar').getAttribute('y')), 0);
  });
});

describe('the windgram', () => {
  it('judges a wind the same in every mark: up to launch by the limits, above it for flying', async () => {
    /* over the limits, and below what is strong in the air */
    use(calmWeek({ speed: 34, gust: kmh(34) }));
    await open('open:elfer', 'page:windgram');
    const verdicts = (query: string): readonly (string | undefined)[] => [
      ...new Set(findAll(query).map(({ dataset }) => dataset['verdict']))
    ];
    for (const marks of ['.barb:not(.halo)', '.on-plate'])
      expect(verdicts(`[data-section=windgram] .sky ${marks}`), marks).toEqual(
        expect.arrayContaining(['no', undefined])
      );
  });
  it('has the values at launch in the colour of the gusts', async () => {
    use(calmWeek({ speed: 10, gust: kmh(60) }));
    await open('open:elfer', 'page:windgram');
    expect(has('.values [data-verdict="no"]')).toBe(true);
  });
  it('has the arrow of the wind in the colour of its direction', async () => {
    const colours = new Map<number, string | undefined>();
    for (const from of [0, 45, 90, 135, 180, 225, 270, 315]) {
      use(eachHour(hour => calm(hour, { from, speed: 14, gust: 4 })));
      await open('open:elfer');
      colours.set(S.site!.sectors[from / 45]!, find('.sky .needle').dataset['verdict']);
    }
    expect(Object.fromEntries(colours)).toEqual({ 0: 'no', 1: 'care', 2: undefined });
  });
  it('has the values at launch for another launch, whatever height was touched before', async () => {
    await open('open:elfer', 'page:windgram');
    S.probe = 3500;
    await settle();
    const touched = textOf('.values');
    await go(SEEGRUBE);
    expect([touched, textOf('.values')]).toEqual([expect.stringMatching(/^3500/), expect.not.stringMatching(/^3500/)]);
  });
  it('names what is at the touched height, with its depth or its rate', async () => {
    const valuesAt = async (z: number, weather: Weather): Promise<string | undefined> => {
      use(eachHour(hour => calm(hour, weather)));
      await open('open:elfer', 'page:windgram');
      S.probe = z;
      await settle();
      return textOf('.values > div');
    };
    const lift = { top: 2600, climb: 2, base: 2600, cloudTop: 3400, clouds: 'cumulus' } as const;
    expect(await valuesAt(2800, { lift })).toMatch(/Cumulus \d+ m deep$/);
    expect(await valuesAt(1800, { rain: 2 })).toMatch(/Rain 2\.0 mm\/h$/);
  });
  it('has the climb rate of every height as bands of colour', async () => {
    await open('open:elfer', 'page:windgram');
    const colours = new Set(findAll('[data-section=windgram] [data-lift]').map(({ dataset }) => dataset['lift']));
    expect(colours.size).toBeGreaterThan(2);
  });
  it('has no wind behind the numbers of the lift', async () => {
    await open(SEEGRUBE, 'page:windgram');
    const covered: string[] = [];
    for (const hour of [11, 12, 13, 14, 15, 16]) {
      S.t = 48 + hour;
      await settle();
      const [top] = findAll('[data-section=windgram] .number[data-lift]');
      const [x, y] = [Number(top!.getAttribute('x')), Number(top!.getAttribute('y'))];
      for (const barb of findAll('[data-section=windgram] .barb:not(.halo)')) {
        const [right, down] = /translate\(([\d.-]+) ([\d.-]+)/
          .exec(barb.parentElement!.getAttribute('transform')!)!
          .slice(1)
          .map(Number);
        const beside = (right! - x) * (top!.getAttribute('text-anchor') === 'end' ? -1 : 1);
        if (beside > 0 && beside < 36 && down! > y - 14 && down! < y + 20) covered.push(`${hour}:00`);
      }
    }
    expect(covered).toEqual([]);
  });
  it('has round heights AGL, in metres and in feet', async () => {
    const numbersIn = async (units: typeof S.units): Promise<readonly string[]> => {
      await open('open:elfer', 'page:windgram', 'above');
      S.units = units;
      await settle();
      return textsOf('.story .axis-number').filter(text => text.startsWith('+'));
    };
    expect([await numbersIn(METRIC), await numbersIn(IMPERIAL)]).toEqual([
      ['+500', '+1000', '+1500'],
      ['+1k', '+2k', '+3k', '+4k', '+5k', '+6k']
    ]);
  });
  it('has the highest and the strongest lift of each of three days, and their airspace', async () => {
    const lifts: Readonly<Record<number, readonly [top: number, climb: number]>> = { 13: [2300, 3.4], 15: [3600, 3] };
    use(
      eachHour((hour, t) => {
        const [top, climb] = t < 48 ? (lifts[t % 24] ?? [2500, 2]) : [2900, 4];
        return calm(hour, { lift: { ...hour.lift, top, climb } });
      })
    );
    await open('open:elfer', 'span:3');
    const tops = textsOf('.story .number[data-lift]');
    expect([tops, textsOf('.story .climb-number')]).toEqual([
      ['3600', '3600', '2900'],
      ['3.4', '3.4', '4.0']
    ]);
    await go('back', SEEGRUBE, 'span:3');
    const zones = (): readonly string[] => textsOf('.story .on-zone');
    const three = zones();
    await go('span:1');
    expect(three.length).toBeGreaterThan(0);
    expect(zones()).toEqual(three);
  });
  it('keeps its three days while the open one is among them', async () => {
    const days = (): readonly string[] => textsOf('.story .day-name');
    await open('day:3', 'open:elfer', 'page:windgram', 'span:3');
    const three = days();
    expect(three).toHaveLength(3);
    for (const day of [2, 4]) {
      await go(`day:${day}`);
      expect(days()).toEqual(three);
    }
    await go('day:5');
    expect(days().slice(0, 2)).toEqual(three.slice(1));
  });
  it('has the days at the places of the ones before while they move', () => {
    const [one, three] = ([1, 3] as const).map(span =>
      cameraAt({ open: 1, w: 390, day: 3, hour: 13, shown: { from: span === 1 ? 3 : 2, span } })
    );
    const at = (share: number, hour: number): number => {
      const { x, scale } = stripAt(one!, three!, 3, share);
      return x + scale * three!.xOf(3)(hour);
    };
    for (const hour of [9, 18]) {
      expect(at(0, hour)).toBeCloseTo(one!.xOf(3)(hour), 6);
      expect(at(1, hour)).toBeCloseTo(three!.xOf(3)(hour), 6);
    }
  });
  it('opens one day into three from its place, without another drawing on the way', async () => {
    const line = (): number => Number(/^M([\d.]+)/.exec(find('.time-line').getAttribute('d')!)![1]);
    await open('day:3', 'open:elfer', 'page:windgram');
    const one = line();
    S.still = false;
    act('span:3');
    await pass(20);
    const days = find('.sky-days');
    const [first, start] = [line(), days.style.transform];
    await pass(100);
    const [second, next] = [line(), days.style.transform];
    expect(find('.sky-days')).toBe(days);
    expect(new Set([start, next, '']).size).toBe(3);
    await pass(1000);
    expect(find('.sky-days').style.transform).toBe('');
    const all = [one, first, second, line()];
    expect(all).toEqual(all.toSorted((a, b) => a - b));
  });
});
it('has every height at a tow field above the field', async () => {
  /* a QNH reads like a height */
  use(eachHour(hour => ({ ...hour, pressure: null })));
  for (const page of [[], ['page:windgram'], ['page:meteogram'], ['span:3']]) {
    await open(TOW_FIELD, ...page);
    const heights = textsOf('svg :is(.number, .axis-number, .on-zone, .on-plate)').flatMap(
      text => /[+−]?[\d,]{3,}$/.exec(text) ?? []
    );
    expect(heights.length, page.join()).toBeGreaterThan(1);
    expect(heights.filter(text => !text.startsWith('+'))).toEqual([]);
  }
});

describe('the sounding', () => {
  it('has the wind of each height, and at launch the one of the meteogram', async () => {
    /* the wind grows by 1 km/h every 10 m */
    const rows = await rowsIn(({ levels }) => ({
      levels: levels.map(level => ({ ...level, ...blow(45, (level.z - 1500) / 10) }))
    }));
    const [own] = /^\d+/.exec(rows['Wind at launch']!)!;
    await go('page:sounding');
    /* the wind at launch has its gusts beside it */
    const speeds = textsOf('[aria-label^="Sounding"] .on-plate').map(text => parseInt(text, 10));
    expect(speeds).toContain(Number(own));
    expect(new Set(speeds.filter(speed => speed > 10)).size).toBeGreaterThan(3);
  });
  it('has the freezing level of every hour, and the pressure at sea level', async () => {
    use(
      eachHour((hour, t) => ({
        ...hour,
        ...{ pressure: 900, ground: 980 },
        levels: hour.levels.map(level => ({ ...level, temp: 25 + (t % 24) - level.z / 130 }))
      }))
    );
    await open('open:elfer', 'page:meteogram');
    const line = find('[data-section=meteogram] [data-of=freezing]').getAttribute('d')!;
    expect(new Set([...line.matchAll(/[ML][\d.]+ ([\d.]+)/g)].map(([, y]) => y)).size).toBe(dayHours().length);
    expect(meteogramRows()['QNH, hPa']).toMatch(/^101[1-3]$/);
  });
});

describe('the comparison', () => {
  const textsIn = (chart: string): readonly string[] => textsOf(`svg[aria-label^="${chart}"] text`);
  const hillsIn = (): readonly boolean[] => findAll('.hour-row').map(row => row.querySelector('.hill') !== null);
  /** The best model at the open launch, and another one. */
  const twoRuns = (): readonly Run[] => valueOf(feed.runs(S.site!))!.slice(0, 2);
  it('of models has the hours, the lift and the gusts of each one', async () => {
    await open('open:elfer');
    const [, coarse] = twoRuns();
    use(
      withHours((hour, { choice: { model } }) => {
        const isCoarse = model === coarse!.model;
        const lift = { top: isCoarse ? 2300 : 2700, climb: 1.5, base: null, cloudTop: null, clouds: 'none' } as const;
        return hour && calm(hour, { lift, gust: isCoarse ? null : kmh(90), rain: isCoarse ? 4 : 0 });
      })
    );
    await go('page:models');
    expect(textsOf('.hour-row .model-name')).toEqual(['ICON7 km', 'GFS28 km']);
    expect(textsIn('Top of lift')).toEqual(['m', '2700', 'ICON', '2300', 'GFS']);
    /* over the limit, and not known */
    expect(textsIn('Gusts')).toEqual(['km/h', '90', 'ICON', '?', 'GFS']);
    expect(findAll('[aria-label^=Gusts] .on-plate:not(.label)').map(({ dataset }) => dataset['verdict'])).toEqual([
      'no',
      undefined
    ]);
  });
  it('of more models than fit has the one in use and the range of the others', async () => {
    await open('open:elfer');
    const [best] = twoRuns();
    const others = [2, 7, 13, 28].map(gridKm => ({ ...best!, gridKm, model: `m${gridKm}`, name: `ICON-${gridKm}` }));
    const changedHours = withHours((hour, { choice: { model } }) => {
      const n = others.findIndex(one => one.model === model);
      const lift = { top: 2700 - 100 * n, climb: 1.5, base: null, cloudTop: null, clouds: 'none' } as const;
      return hour && calm(hour, { lift, gust: kmh(20 + n) });
    });
    use({ ...changedHours, runs: () => ready([best!, ...others]) });
    await go('page:models');
    expect(textsOf('.hour-row .model-name')).toHaveLength(5);
    expect(textsIn('Top of lift')).toEqual(['m', '2800', 'ICON 7', '2400–2700', 'Others']);
    expect(textsIn('Gusts')).toEqual(['km/h', '19', 'ICON 7', '20–23', 'Others']);
  });
  it('of runs has the hours and the wind of each one', async () => {
    use(
      withHours((hour, { choice: { before = 0 } }) => {
        const speed = 6 + before * 6;
        return hour && calm(hour, { from: 270, speed, rain: before && 4 });
      })
    );
    await open('open:elfer', 'page:runs');
    const winds = ['6km/h', '08:00', '12', '02:00', '18', '20:00', '24', '14:00', '30', '08:00'];
    expect(textsIn('Wind 750 m AGL')).toEqual(['+750', 'm', ...winds]);
    expect(textsOf('.hour-row .model-name')).toEqual(['08:00', '02:00', '20:00Wed', '14:00Wed', '08:00Wed']);
  });
  it('says whether a forecast is loading, did not load, or ends before the day', async () => {
    await open('open:elfer', 'page:models');
    const [, { model, name, gridKm }] = twoRuns() as readonly [Run, Run];
    const row = `${name}, ${gridKm} km grid`;
    const weekFor = (is: (choice: Choice) => boolean, answer: ReturnType<Feed['week']>): Feed =>
      changed({ week: (place, choice, first) => (is(choice) ? answer : feed.week(place, choice, first)) });
    const isSecond = (choice: Choice): boolean => choice.model === model;
    const runsWith = (change: Partial<Run>): Feed =>
      changed({
        runs: () => ready(valueOf(feed.runs(S.site!))!.map(run => (run.model === model ? { ...run, ...change } : run)))
      });
    const said = async (source: Feed): Promise<string | null | undefined> => {
      use(source);
      await settle();
      return namesOf('.hour-row')[2];
    };
    expect(await said(feed)).toMatch(new RegExp(`^${row}, (In limits|Marginal|No-go)`));
    expect(await said(weekFor(isSecond, LOADING))).toBe(`${row}, Loading`);
    expect(await said(weekFor(isSecond, blank('failed')))).toBe(`${row}, No data`);
    expect(await said(runsWith({ end: 0 }))).toBe(`${row}, ends before this day`);
    expect(await said(runsWith({ start: Infinity }))).toBe(`${row}, starts after this day`);
    await go('page:runs');
    const isOld = ({ before }: Choice): boolean => before === 2;
    expect(await said(weekFor(isOld, LOADING))).toBe('Older run, Loading');
    expect(await said(weekFor(isOld, unserved('archive')))).toBe('Older run, No data');
    expect(await said(weekFor(isOld, blank('offline')))).toBe('Older run, No signal');
    expect(hillsIn()[2]).toBe(false);
  });
});
it('has the time of the run, with its day if it is not from today, and the ground of the model', async () => {
  await open('open:elfer');
  const cycle = feed.clock(S.site!).ms(-24 + 6);
  const source = eachHour(hour => ({ ...hour, ground: 1230 }));
  use(
    changed(
      {
        week: (...how) =>
          mapReading(source.week(...how), week => ({ ...week, run: ms => ({ ...week.run(ms)!, cycle }) }))
      },
      source
    )
  );
  await go('page:info');
  expect(textOf('[data-hold="Forecast model"] small')).toMatch(/^7 km, Wed 06:00, terrain 1230\sm$/);
});
it('has values between those of two hours at half past', async () => {
  await open('open:elfer');
  const [before, after] = [NOON, NOON + 1].map(t => hourAt(S.site!, t)!.gust!) as [number, number];
  expect(momentOf(S.site!, NOON + 0.5).gust).toBeCloseTo(mix(before, after, 0.5), 6);
});
