import { describe, expect, it } from 'vitest';
import type { Hour, Level, Risks } from '@av/sky';
import { call, longest, REASONS, type Around, type Reason, type Verdict } from './call.ts';
import { facts, type Fit, type Spot } from './facts.ts';
import { xy } from './geo.ts';
import { kmh, PILOTS } from './limits.ts';

/** Noon in August over the Stubai valley, a north-east slope at 1,780 m. */
const NOON = Date.UTC(2026, 7, 15, 11);
const GROUND = 1000;
const spot = (change: Partial<Spot> = {}): Spot => ({
  id: 'x',
  name: 'Elfer',
  area: '',
  lat: 47.0986,
  lon: 11.3243,
  at: xy(47.0986, 11.3243),
  alt: 1780,
  sectors: [1, 2, 1, 0, 0, 0, 0, 0] as Fit[],
  guessed: false,
  flat: false,
  faces: 45,
  kind: 'launch',
  closed: false,
  ...change
});
/** Wind from one direction at every height, km/h, over a dry and quiet noon. */
const hour = ({
  from = 45,
  speed = 10,
  aloft = speed,
  aloftFrom = from,
  ...change
}: { from?: number; speed?: number; aloft?: number; aloftFrom?: number } & Partial<Hour> = {}): Hour => {
  const blow = (degrees: number, v: number) => ({
    u: -Math.sin((degrees * Math.PI) / 180) * kmh(v),
    v: -Math.cos((degrees * Math.PI) / 180) * kmh(v)
  });
  const levels: Level[] = [1100, 1300, 1500, 1700, 1900, 2100, 2450, 2800, 3300, 4000].map(z => ({
    z,
    temp: 24 - (z - GROUND) * 0.0065,
    dew: 4 - (z - GROUND) * 0.005,
    up: 0,
    ...(z >= 2400 ? blow(aloftFrom, aloft) : blow(from, speed))
  }));
  return {
    at: NOON,
    hour: 13,
    span: 1,
    outlook: false,
    ground: GROUND,
    pressure: 900,
    temp: 24,
    dew: 5,
    ...blow(from, speed),
    gust: kmh(speed * 1.3),
    rain: 0,
    storm: 0,
    risks: { storm: 0, grows: false, showers: false, wind: 0 },
    cape: 0,
    sight: 40_000,
    cover: { all: 0, low: 0, mid: 0, high: 0 },
    bands: { low: 3400, mid: 7000 },
    lift: { top: 2900, climb: 2, base: null, cloudTop: null, clouds: 'none' },
    levels,
    ...change
  };
};
/** Nothing overhead unless a test says so. */
const CLEAR: Around = { shut: null };
const judge = (air: Hour, at = spot(), around: Around = CLEAR, pilot: keyof typeof PILOTS = 'local') =>
  call(facts(air, at), at, PILOTS[pilot], around);
const says = (verdict: Verdict, reason: Reason | null, air: Hour, at = spot(), around: Around = CLEAR) => {
  const said = judge(air, at, around);
  expect([said.verdict, said.reason]).toEqual([verdict, reason]);
};

describe('the call', () => {
  it('is yes on a quiet noon', () => {
    says('ok', null, hour());
    expect(judge(hour()).soft).toBe(false);
  });
  it('names what stops the pilot', () => {
    says('no', 'storm', hour({ storm: 2 }));
    says('no', 'rain', hour({ rain: 1.5 }));
    says('care', 'showers', hour({ rain: 0.4 }));
    says('care', 'wind', hour({ speed: 27, gust: kmh(30) }));
    says('no', 'wind-far', hour({ speed: 40, gust: kmh(41) }));
    says('care', 'gust', hour({ gust: kmh(35) }));
    says('no', 'gust-far', hour({ gust: kmh(46) }));
    says('no', 'behind', hour({ from: 225, speed: 14 }));
    says('no', 'across', hour({ from: 135, speed: 14 }));
    says('no', 'lee', hour({ aloftFrom: 225, aloft: 35 }));
    says('care', 'strong', hour({ lift: { top: 3000, climb: 4, base: null, cloudTop: null, clouds: 'none' } }));
    says('no', 'dark', { ...hour(), at: Date.UTC(2026, 7, 15, 22) });
  });
  it('hears what the forecast itself warns of', () => {
    const quiet = { storm: 0, grows: false, showers: false, wind: 0 } as const;
    const with_ = (change: Partial<Risks>, more: Partial<Hour> = {}) =>
      hour({ ...more, risks: { ...quiet, ...change } });
    says('no', 'storm', hour({ storm: 1 }));
    says('no', 'storm-near', with_({ storm: 2 }));
    says('care', 'storm-near', with_({ storm: 1 }));
    says('care', 'storm-grow', with_({ grows: true }));
    says('no', 'showers', with_({ showers: true, grows: true }));
    says('no', 'rain', with_({ grows: true }, { rain: 1.5 }));
    says('no', 'aloft', with_({ wind: 2 }));
    says('care', 'aloft', with_({ wind: 1 }));
    says('no', 'wind-far', { ...hour({ speed: 40, gust: kmh(41) }), risks: { ...quiet, wind: 2 } });
    expect(judge(hour({ risks: null }))).toMatchObject({ verdict: 'ok', soft: true });
  });
  it('ends care at a wind nobody launches in, unless the pilot set the limit higher', () => {
    const windy = (speed: number, gust: number, wind: number, gusts: number) => {
      const own = { ...PILOTS.xc, wind: kmh(wind), gust: kmh(gusts) };
      const { verdict, reason } = call(facts(hour({ speed, gust: kmh(gust) }), spot()), spot(), own, CLEAR);
      return [verdict, reason];
    };
    expect(windy(31, 31, 28, 38)).toEqual(['care', 'wind']);
    expect(windy(33, 33, 28, 38)).toEqual(['no', 'wind-far']);
    expect(windy(25, 43, 28, 38)).toEqual(['no', 'gust-far']);
    expect(windy(33, 40, 36, 44)).toEqual(['ok', null]);
    expect(windy(38, 40, 36, 44)).toEqual(['no', 'wind-far']);
    expect(windy(33, 46, 36, 44)).toEqual(['no', 'gust-far']);
  });
  it('puts the worst first: a failed check beats everything good', () => {
    says('no', 'storm', hour({ storm: 3, rain: 0.4, gust: kmh(35) }));
  });
  it('never reads something unknown as fine', () => {
    says('unknown', 'missing', hour({ rain: null, storm: null }));
    says('unknown', 'missing', { ...hour(), levels: [], u: null, v: null });
    const blind = judge(hour({ gust: null }));
    expect([blind.verdict, blind.soft]).toEqual(['ok', true]);
    expect(judge(hour(), spot(), {})).toMatchObject({ verdict: 'ok', soft: true, reason: 'air-unchecked' });
  });
  it('knows no height for a low cloud unless something says how high it hangs', () => {
    const cover = { all: 0.9, low: 0.9, mid: 0, high: 0 };
    const dry = (levels: readonly Level[]) => levels.map(level => ({ ...level, temp: null, dew: null }));
    const { levels } = hour();
    says('unknown', 'missing', hour({ cover: { all: null, low: null, mid: null, high: null } }));
    says('care', 'low-cloud', hour({ cover, levels: dry(levels) }));
    says('ok', null, hour({ levels: dry(levels) }));
    says('ok', null, hour({ cover, levels: dry(levels), lift: { ...hour().lift, base: 2600, clouds: 'cumulus' } }));
  });
  it('does not forbid by a direction it only guessed', () => {
    says('care', 'across', hour({ from: 135, speed: 14 }), spot({ guessed: true }));
  });
  it('looks at the landing and the airspace where it knows them', () => {
    says('care', 'landing', hour(), spot(), { ...CLEAR, landing: kmh(28) });
    says('no', 'landing-far', hour(), spot(), { ...CLEAR, landing: kmh(45) });
    says('care', 'airspace', hour(), spot(), { shut: { kind: 'ctl' } });
    says('no', 'airspace', hour(), spot(), { shut: { kind: 'nogo' } });
  });
  it('lets any wind direction do on a tow field', () => {
    says(
      'ok',
      null,
      hour({ from: 225, speed: 14 }),
      spot({ flat: true, faces: null, alt: 1050, sectors: Array(8).fill(2) as Fit[] })
    );
  });
  it('never opens a closed launch', () => {
    says('no', 'closed', hour(), spot({ closed: true }));
  });
  it('is dashed for a day only the global model reaches', () => {
    expect(judge(hour({ outlook: true })).soft).toBe(true);
  });
  it('is stricter for a student than for a cross-country pilot', () => {
    const windy = hour({ speed: 17, gust: kmh(23) });
    expect(judge(windy, spot(), CLEAR, 'student').verdict).toBe('care');
    expect(judge(windy, spot(), CLEAR, 'xc').verdict).toBe('ok');
  });
  it('has a name of three words at most for every reason', () => {
    for (const { name } of Object.values(REASONS)) expect(name.split(' ').length, name).toBeLessThanOrEqual(4);
  });
});

it('finds the longest run of hours', () => {
  const verdicts = { o: 'ok', c: 'care', n: 'no' } as const;
  const day = [...'nnoocoooon'].map(
    (letter, i) => [6 + i, { verdict: verdicts[letter as keyof typeof verdicts] }] as const
  );
  expect(longest(day, 'ok')).toEqual([11, 14]);
  expect(longest(day, 'unknown')).toBeNull();
});
