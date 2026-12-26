import { beforeEach, describe, expect, it } from 'vitest';
import { clockAt, LOWEST_WIND } from '@av/feed';
import { distance, kmh, LIMIT_RANGES, pilotOf, PILOTS, xy, type Spot } from '@av/pilot';
import { frame } from '../size.ts';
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
    expect(there({ site: elfer, pane: 'launch', page: 'sound', tall: true })).toMatchObject({
      site: { lat: 47.0986, lon: 11.3243 },
      page: 'sound',
      tall: true
    });
  });
  it('keeps the name of a place that is not listed', () => {
    expect(there({ site: { ...elfer, kind: 'pin', name: 'Über dem See & Co' }, pane: 'launch' }).name).toBe(
      'Über dem See & Co'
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
    expect(there({}, { wind: true, height: LOWEST_WIND }).height).toEqual(LOWEST_WIND);
    /* v1 has the wind at 10 m, below the lowest one here */
    expect(readLink('?wheight=surface').height).toEqual(LOWEST_WIND);
  });
  it('keeps a glide with its wing', () => {
    const link = there({
      pane: 'glide',
      site: elfer,
      wing: { ratio: 8, speed: 10, sink: 0 },
      glide: {
        from: { kind: 'site' },
        goal: xy(47.13, 11.36),
        startHeight: 40,
        goalHeight: 100,
        still: true,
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
    const glide = { ...S.glide, from: { kind: 'spot', at: xy(47.2, 11.4) }, goal: xy(47.25, 11.45) } as const;
    expect(there({ pane: 'glide', glide }).glide!.from).toEqual({ lat: 47.2, lon: 11.4 });
  });
  it('keeps every overlay, on or off', () => {
    const map = { cloud: true, pressure: true, meeting: true, airspace: true, rain: false, launches: false };
    expect(there({}, map).map).toMatchObject(map);
  });
  it('keeps a limit of zero for the cloud base', () => {
    expect(readLink('?limits=22,30,18,3.5,0').limits?.gap).toBe(0);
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
  it('has the launch beside the map in the wide layout', () => {
    const { w, h } = frame;
    const phone = there({ site: elfer }).site;
    Object.assign(frame, { w: 1280, h: 800 });
    const wide = there({ site: elfer }).site;
    Object.assign(frame, { w, h });
    expect([phone, wide]).toEqual([null, { lat: 47.0986, lon: 11.3243 }]);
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
    reset({ t: 38, site: elfer, pane: 'launch', limits: { ...PILOTS.student, gust: kmh(22.53) } });
    const link = readLink(writeLink(S, clock, { sent: Date.UTC(2026, 7, 13, 6) }));
    expect(link.sent).toBe(Date.UTC(2026, 7, 13, 6));
    expect(link.limits!.gust).toBeCloseTo(kmh(22.53), 9);
    expect(pilotOf({ ...link.limits!, gust: PILOTS.student.gust })).toBe('student');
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
      '?limits=1,2',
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
    const max = Object.entries(LIMIT_RANGES).map(([name, [, greatest]]) => [name, greatest]);
    expect(readLink('?limits=300,300,300,50,9000').limits).toEqual(Object.fromEntries(max));
    expect([Date.UTC(2020, 0, 1), Date.UTC(2030, 0, 1)].map(ms => Math.floor(roundedHour(clock, ms) / 24))).toEqual([
      0, 6
    ]);
  });
});
