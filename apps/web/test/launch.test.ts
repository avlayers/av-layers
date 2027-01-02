/** The pages of a launch against forecasts with known values. */
import { describe, expect, it, vi } from 'vitest';
import { blank, LOADING, mapReading, ready, unserved, valueOf, type Choice, type Feed, type Run } from '@av/feed';
import { kmh, type Verdict } from '@av/pilot';
import { groundAir, read, type Hour } from '@av/air';
import { mix } from '@av/air/math';
import {
  assess,
  assessAll,
  assessDay,
  assessSeen,
  dayHours,
  firstHour,
  format,
  hourAt,
  limitsNow,
  S,
  viewBars
} from '@av/state/testing';
import { momentOf } from '@av/charts';
import { blow, QUIET } from '../../../packages/pilot/test/noon.ts';
import { partText } from '../src/launch/parts.ts';
import { forecastOf } from '../src/paint/forecast.ts';
import { airOf, airOfDay } from '../src/paint/place.ts';
import {
  changed,
  eachHour,
  feed,
  find,
  findAll,
  go,
  headMark,
  headText,
  meteogramRows,
  namesOf,
  NOON,
  open,
  resize,
  settle,
  tap,
  textOf,
  textsOf,
  use,
  withHours
} from './app.ts';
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

it('has one number for a gust in every view: rounded up, and over the limit if that is', async () => {
  use(calmWeek({ speed: 12, gust: kmh(36.4) }));
  await open('open:elfer');
  S.limits = { wind: kmh(28), gust: kmh(36) };
  await settle();
  expect(headText()).toMatch(/^Elfer, Marginal, Gusts over limit/);
  const wind = find<SVGElement>('.sky [data-part=wind]');
  expect([wind.textContent, partText(wind, S.site!, NOON)]).toEqual([
    '1237',
    'Wind at launch 12, gusts 37 km/h, headwind'
  ]);
  await go('page:windgram');
  expect(textOf('[data-section=windgram] .values [data-verdict=care]')).toBe('Wind from NE 12 gusts (37) km/h');
  expect(textsOf('[data-section=windgram] .sky .on-plate')).toContain('1237');
  await go('page:meteogram');
  expect(meteogramRows()).toMatchObject({ 'Wind at launch, km/h': '12, gusts 37, marginal' });
  expect(new Set(textsOf('[data-section=meteogram] .number[data-second]'))).toEqual(new Set(['37']));
  await go('page:models');
  expect(textsOf('svg[aria-label^="Gusts"] text')).toEqual(['km/h', '37', 'ICON', '37', 'GFS']);
  await go('close', 'layer:gust');
  expect(textsOf('[data-mark]')).toContain('Elfer37 km/h');
});
it('has its good hours in the head once the whole day is known', async () => {
  use(withHours((hour, { t }) => (t % 24 > 15 ? undefined : hour && calm(hour))));
  await open('open:elfer');
  const early = textOf('.head small');
  use(calmWeek());
  await settle();
  const hours = textOf('.head small')!;
  expect([early, hours]).toEqual([undefined, expect.stringMatching(/^\d+–\d+$/)]);
  expect(headText()).toBe(`Elfer, In limits ${hours}`);
  /* beside another verdict they follow its reason */
  use(withHours((hour, { t }) => hour && calm(hour, t % 24 === NOON ? { gust: kmh(37) } : {})));
  await settle();
  expect(headText()).toMatch(/^Elfer, Marginal, Gusts over limit\. In limits \d+–12, 14–\d+$/);
});

describe('the meteogram', () => {
  const [LAUNCH, ALOFT] = ['Wind at launch, km/h', 'Strongest wind up to 750 m AGL'] as const;
  const RAIN = 'Rain and thunderstorms';
  const AIR = 'Temperature and dew point at launch';
  it('has the gusts of every hour, the ones of the open hour on the time line', async () => {
    /* with room for a number of two digits in every hour */
    resize({ w: 430, h: 900 });
    await open('open:elfer', 'page:meteogram');
    const gusts = assessDay(S.site!, 0).filter(({ facts }) => facts?.gust != null);
    const [beside, onLine] = ['.number[data-second]', '.on-plate[data-size=xs]'].map(kind =>
      findAll(`[data-section=meteogram] ${kind}`)
    );
    expect([gusts.length > 10, beside!.length, onLine!.length]).toEqual([true, gusts.length - 1, 1]);
  });
  it('has the gusts of the worst hour, also where only every second hour has a number', async () => {
    resize({ w: 340, h: 700 });
    for (const worst of [15, 16]) {
      use(withHours((hour, { t }) => hour && calm(hour, t % 24 === worst ? { gust: kmh(37) } : {})));
      await open('open:elfer', 'page:meteogram');
      const gusts = textsOf('[data-section=meteogram] .number[data-second]');
      expect([gusts.includes('37'), gusts.length < 10], String(worst)).toEqual([true, true]);
    }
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
  it('has the air at a launch far below the ground of the model, as the values line reads it', async () => {
    await open('open:elfer');
    const spot = S.site!;
    const rows = await rowsIn({ ground: spot.alt + 437 });
    const { temp, dew } = groundAir(hourAt(spot, S.t)!, spot.alt);
    const { degrees } = format();
    expect([temp, dew]).not.toContain(null);
    expect(rows).toMatchObject({ [AIR]: `${degrees(temp!)}, dew point ${degrees(dew!)}` });
    /* unknown more than 1,000 m below it */
    expect(await rowsIn({ ground: spot.alt + 1001 })).toHaveProperty([`${AIR}, no data`], '');
  });
  it("draws rain at a warmer launch far below a model ground where it snows, and leaves the map the model's", async () => {
    await open('open:elfer');
    const spot = S.site!;
    /* 0.5 °C at the model's ground 437 m above the launch, under air that cools faster than dry */
    const cold = ({ levels }: Hour): Weather => ({
      ground: spot.alt + 437,
      temp: 0.5,
      dew: 0,
      rain: 2,
      levels: levels.map(level => ({
        ...level,
        temp: 0.5 - 0.0105 * (level.z - spot.alt - 437),
        dew: -1 - 0.0105 * (level.z - spot.alt - 437)
      }))
    });
    await rowsIn(cold);
    const hour = hourAt(spot, S.t)!;
    expect([read(hour).precipitation?.kind, airOf(spot, S.t).precipitation?.kind]).toEqual(['snow', 'rain']);
    expect(airOfDay(spot, Math.floor(S.t / 24)).features.some(({ kind }) => kind === 'rain')).toBe(true);
  });
  it('has rows for rain, the freezing level, poor visibility, darkness and a closed launch only then', async () => {
    const SIGHT = 'Surface visibility, km';
    const warm = ({ levels }: Hour): Weather => ({ levels: levels.map(level => ({ ...level, temp: 25 })) });
    for (const row of [RAIN, 'Freezing level, m']) expect(await rowsIn(warm)).not.toHaveProperty(row);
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

describe('the sounding', () => {
  it('has the wind of each height, and at launch the one of the meteogram', async () => {
    /* the wind grows by 1 km/h every 10 m */
    const rows = await rowsIn(({ levels }) => ({
      levels: levels.map(level => ({ ...level, ...blow(45, (level.z - 1500) / 10) }))
    }));
    const [own] = /^\d+/.exec(rows['Wind at launch, km/h']!)!;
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
        /* above launch, and below the top of the lift */
        levels: hour.levels.map(level => ({ ...level, temp: 14 + (t % 24) / 5 - level.z / 130 }))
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
  it('of models has the lift of one that is too weak on the ground', async () => {
    await open('open:elfer');
    const [, coarse] = twoRuns();
    const climbOf = (model: string | null): number => (model === coarse!.model ? 0.1 : 1.5);
    const lift = { top: 2700, base: null, cloudTop: null, clouds: 'none' } as const;
    use(withHours((hour, { choice: { model } }) => hour && calm(hour, { lift: { ...lift, climb: climbOf(model) } })));
    await go('page:models');
    expect(textsIn('Top of lift').filter(text => /\d|–/.test(text))).toEqual(['2700', '–']);
    const [fine, weak] = findAll('[aria-label^="Top of lift"] .lift-line').map(line => {
      const heights = line
        .getAttribute('d')!
        .match(/(?<=[ML ][\d.]+ )[\d.]+/g)!
        .map(Number);
      return Math.max(...heights);
    });
    const ground = Number(find('[aria-label^="Top of lift"] .chart-ground').getAttribute('y'));
    expect([fine! < ground - 20, weak]).toEqual([true, ground]);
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
    const [, { model }] = twoRuns() as readonly [Run, Run];
    /* a name starts with the words on the row, then says the model if they don't */
    expect(namesOf('.hour-row').slice(1, 3)).toEqual([
      expect.stringMatching(/^ICON 7 km grid, ICON-EU, /),
      expect.stringMatching(/^GFS 28 km grid, /)
    ]);
    const row = 'GFS 28 km grid';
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
  const MODELS = '[data-section=models]';
  it('of models tells loading and failed models from no models, and retries a failure', async () => {
    const retry = vi.fn();
    await open('open:elfer');
    const shows = async (runs: Feed['runs']): Promise<readonly (string | null)[]> => {
      use({ ...changed({ runs }), retry });
      await go('page:models');
      return [textOf(`${MODELS} .loading`) ?? null, ...textsOf(`${MODELS} .blank`)];
    };
    expect(await shows(() => LOADING)).toEqual(['Loading']);
    expect(await shows(() => blank('failed'))).toEqual([null, 'Not loaded']);
    await tap(`${MODELS} .blank[data-act=retry]`);
    expect(retry).toHaveBeenCalledOnce();
    /* an empty list with models still to come, or none */
    expect(await shows(() => ready([], LOADING))).toEqual(['Loading']);
    expect(await shows(() => ready([], blank('failed')))).toEqual([null, 'Not loaded']);
    for (const none of [blank('outside'), ready([])])
      expect(await shows(() => none)).toEqual([null, expect.stringMatching(/^No forecast for this location/)]);
    expect(await shows(feed.runs.bind(feed))).toEqual([null]);
    expect(textsOf(`${MODELS} .hour-row .model-name`)).toEqual(['ICON7 km', 'GFS28 km']);
  });
});
it.each([390, 1280])('keeps launch facts and directions available without the weather at %i px', async w => {
  resize({ w, h: 800 });
  await open('open:elfer', 'page:info');
  for (const week of [LOADING, blank('failed'), blank('offline')]) {
    use(changed({ week: () => week }));
    await settle();
    expect(textOf('.place')).toContain('1790 m');
    expect(find('.tiles a').getAttribute('href')).toContain('47.0986');
    expect(find('[data-act^="copy-gps:"]').getAttribute('data-act')).toBe('copy-gps:47.09860, 11.32430');
    await go('page:windgram');
    expect(findAll('.nothing, .picture-wait').length).toBeGreaterThan(0);
    expect(find('[data-act="page:info"]').textContent).toBe('Info');
    await go('page:info');
  }
});
it('has the time of the run, with its day if it is not from today', async () => {
  await open('open:elfer');
  const cycle = feed.clock(S.site!).ms(-24 + 6);
  use(
    changed({
      week: (...how) =>
        mapReading(feed.week(...how), week => ({ ...week, run: ms => ({ ...week.run(ms)!, cycle, forced: cycle }) }))
    })
  );
  await go('page:info');
  expect(find('[data-hold="Forecast model, grid and run"]').parentElement!.textContent).toContain(
    'ICON-EU7 km, Wed 06:00'
  );
});
it('has values between those of two hours at half past', async () => {
  await open('open:elfer');
  const [before, after] = [NOON, NOON + 1].map(t => hourAt(S.site!, t)!.gust!) as [number, number];
  expect(momentOf(forecastOf(S.site!), NOON + 0.5).gust).toBeCloseTo(mix(before, after, 0.5), 6);
});
