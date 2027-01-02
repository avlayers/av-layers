import { beforeEach, describe, expect, it } from 'vitest';
import { clockAt } from '@av/feed';
import { distance, kmh, LIMIT_RANGES, xy, type Spot } from '@av/pilot';
import { STRICT } from '../../../pilot/test/limits.ts';
import { reset, S, type State } from '../state.ts';
import { exactHour, roundedHour } from '../time.ts';
import { readLink, writeLink } from './index.ts';

const clock = clockAt('Europe/Vienna', Date.UTC(2026, 7, 13, 8));
const elfer = {
  id: 'elfer',
  name: 'Elfer',
  area: '',
  lat: 47.0986,
  lon: 11.3243,
  at: xy(47.0986, 11.3243),
  alt: 1780,
  sectors: [],
  guessed: false,
  flat: false,
  faces: 45,
  closed: false,
  kind: 'launch'
} as unknown as Spot;
const there = (change: Partial<State>, map: Partial<State['map']> = {}) => {
  reset({ t: 38, ...change });
  Object.assign(S.map, map);
  return readLink(writeLink(S, clock));
};
beforeEach(() => {
  reset();
});

describe('a link', () => {
  it('opens the same view and hour', () => {
    const link = there({}, { x: 195_900, y: 131_100, k: 1.4 });
    expect(link.camera!.at).toEqual([expect.closeTo(195_900, 0), expect.closeTo(131_100, 0)]);
    expect(link.camera!.k).toBeCloseTo(1.4, 1);
    expect(roundedHour(clock, link.at!)).toBe(38);
  });
  it('opens the same launch and page', () => {
    expect(there({ site: elfer, pane: 'launch', page: 'sounding', tall: true })).toMatchObject({
      site: { lat: 47.0986, lon: 11.3243 },
      page: 'sounding',
      tall: true
    });
  });
  it('keeps a linked launch while it is still loading', () => {
    const requested = { lat: 47.1451, lon: 11.3078, name: 'Elfer', aloft: 2650.4 };
    expect(there({ requested, pane: 'launch', page: 'windgram', span: 3, tall: true })).toMatchObject({
      site: { lat: 47.1451, lon: 11.3078 },
      name: 'Elfer',
      aloft: 2650,
      page: 'windgram',
      span: 3,
      tall: true
    });
    expect(there({ requested }).site).toBeNull();
  });
  it('opens the forecast at the height of a wing, and ignores a height that no wing has', () => {
    expect(there({ site: { ...elfer, aloft: 2650.4 }, pane: 'launch' }).aloft).toBe(2650);
    expect(['', 'high', '-5', '12000'].map(aloft => readLink(`?aloft=${aloft}`).aloft)).toEqual(Array(4).fill(null));
  });
  it('keeps the name of a launch and of any other place', () => {
    const nameOf = (site: Partial<Spot>): string => there({ site: { ...elfer, ...site }, pane: 'launch' }).name;
    expect([nameOf({}), nameOf({ kind: 'pin', name: 'Über dem See & Co' }), nameOf({ kind: 'pin', name: '' })]).toEqual(
      ['Elfer', 'Über dem See & Co', '']
    );
  });
  it('keeps the layer, the overlays and the style of the wind', () => {
    for (const layer of [
      'climb',
      'top',
      'base',
      'stars',
      'vertical',
      'gust',
      'cape',
      'cover',
      'sight',
      'ridge',
      'speed'
    ] as const)
      expect(there({}, { layer }).layer, layer).toBe(layer);
    /* these have signs on the map, but no colours */
    expect(['storm', 'rain', 'low-cloud', 'cloud-cover-low'].map(layer => readLink(`?layer=${layer}`).layer)).toEqual([
      null,
      null,
      null,
      'cover'
    ]);
    expect(
      there({}, { wind: true, height: { kind: 'sea', metres: 3000 }, flow: false, marks: true, airspace: true })
    ).toMatchObject({
      map: { wind: true, airspace: true, flow: false, marks: true },
      height: { kind: 'sea', metres: 3000 }
    });
    expect(there({}, { wind: true, height: { kind: 'top' } }).height).toEqual({ kind: 'top' });
    expect(there({}, { wind: true, height: { kind: 'surface' } }).height).toEqual({ kind: 'surface' });
    /* v1 has the wind at 10 m, below the lowest one here */
    expect(readLink('?wheight=surface').height).toEqual({ kind: 'surface' });
  });
  it('keeps a glide with its wing', () => {
    const link = there({
      pane: 'glide',
      site: elfer,
      wing: { ratio: 8, speed: 10, sink: 0, goalHeight: 100 },
      glide: {
        from: { at: elfer.at, spot: elfer },
        goal: xy(47.13, 11.36),
        startHeight: 40,
        along: null,
        isWindless: true,
        tuned: false,
        wing: null
      }
    });
    expect(link.glide).toMatchObject({
      from: { lat: 47.0986, lon: 11.3243 },
      to: { lat: 47.13, lon: 11.36 },
      still: true,
      polar: { wing: { ratio: 8, speed: 10, sink: 0 }, startHeight: 40, goalHeight: 100 }
    });
  });
  it('keeps a glide from any place', () => {
    const glide = { ...S.glide, from: { at: xy(47.2, 11.4), spot: null }, goal: xy(47.25, 11.45) } as const;
    expect(there({ pane: 'glide', glide }).glide!.from).toEqual({ lat: 47.2, lon: 11.4 });
  });
  it('keeps every overlay, on or off', () => {
    const map = { cloud: true, pressure: true, meeting: true, airspace: true, rain: false, launches: false };
    expect(there({}, map).map).toMatchObject(map);
  });
  it('keeps the limits', () => {
    expect(readLink('?limits=22,30').limits).toEqual({ wind: kmh(22), gust: kmh(30), unit: 'km/h' });
  });
  it('keeps a route with its start and speed', () => {
    const points = [xy(47.1451, 11.3078), xy(47.0608, 11.247), xy(47.1451, 11.3078)];
    const link = there({ pane: 'route', route: { ...S.route, points, speed: kmh(27), overGround: true } });
    expect(link.route).toMatchObject({ overGround: true, speed: kmh(27) });
    link.route!.points.forEach((at, i) => {
      expect(distance(at, points[i]!)).toBeLessThan(2);
    });
    expect(roundedHour(clock, link.route!.start!)).toBe(38);
  });
  it.each([11, 11.25, 11.5, 11.75])('keeps the start of a route at %s hours', t => {
    const points = [xy(47, 11), xy(47.1, 11.2)];
    const link = there({ t, pane: 'route', route: { ...S.route, points } });
    expect(exactHour(clock, link.route!.start!)).toBe(t);
    expect(roundedHour(clock, link.at!)).toBe(t < 11.5 ? 11 : 12);
  });
  it('has the hour of the forecast in a time zone with half hours', () => {
    /* the forecast at noon is the one of 07:00 UTC, which is 12:30 there */
    const delhi = clockAt('Asia/Kolkata', Date.UTC(2026, 7, 13, 8));
    const again = [11.4, 11.6, 12].map(t => {
      reset({ t });
      return roundedHour(delhi, readLink(writeLink(S, delhi)).at!);
    });
    expect(again).toEqual([11, 12, 12]);
  });
  it('has a launch only while it is open', () => {
    expect([there({ site: elfer }).site, there({ site: elfer, pane: 'launch' }).site]).toEqual([
      null,
      { lat: 47.0986, lon: 11.3243 }
    ]);
  });
  it('tells the best model apart from none', () => {
    expect(['?model=auto', '?model=icon-eu', '?model=!', '?'].map(link => readLink(link).model)).toEqual([
      null,
      'icon-eu',
      undefined,
      undefined
    ]);
    expect([there({ model: null }).model, there({ model: 'gfs' }).model]).toEqual([null, 'gfs']);
  });
  it('keeps the limits of the sender', () => {
    /* 14 mph */
    reset({ t: 38, site: elfer, pane: 'launch', limits: { ...STRICT, gust: kmh(22.53) } });
    const link = readLink(writeLink(S, clock, { sent: Date.UTC(2026, 7, 13, 6) }));
    expect(link.sent).toBe(Date.UTC(2026, 7, 13, 6));
    expect(link.limits!.gust).toBeCloseTo(kmh(22.53), 9);
  });
});
describe('a link that is not valid', () => {
  it('is ignored', () => {
    for (const search of [
      '',
      '?',
      '?lat=x&lon=&z=99',
      '?site=91,200',
      '?site=47',
      '?route=%%%',
      '?glide=1',
      '?layer=<script>',
      '?limits=20',
      '?limits=20,30,40',
      '?t=yesterday',
      '?t=%2B275760-09-13',
      '?page=__proto__',
      '?wheight=-5',
      '?wheight=8000'
    ]) {
      const link = readLink(search);
      expect(
        [link.site, link.route, link.glide, link.at, link.page, link.limits, link.height, link.layer],
        search
      ).toEqual(Array(8).fill(null));
    }
  });
  it('is limited to valid ranges', () => {
    expect(readLink('?lat=47&lon=11&z=99').camera!.k).toBeLessThan(200);
    expect(readLink('?glide=47,11&glidePolar=99,500,99999,9,9999').glide!.polar).toEqual({
      wing: { ratio: 20, speed: kmh(80), sink: 5 },
      startHeight: 3000,
      goalHeight: 1000
    });
    expect(readLink('?limits=300,1').limits).toEqual({
      wind: LIMIT_RANGES.wind[1],
      gust: LIMIT_RANGES.gust[0],
      unit: 'km/h'
    });
    expect([Date.UTC(2020, 0, 1), Date.UTC(2030, 0, 1)].map(ms => Math.floor(roundedHour(clock, ms) / 24))).toEqual([
      0, 6
    ]);
  });
});
