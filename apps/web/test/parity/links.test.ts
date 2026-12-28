/** A link opens the same place, hour, route or glide in v1 and v2. */
import { beforeEach, describe, expect, it } from 'vitest';
import { clockAt } from '@av/feed';
import { distance, kmh, xy } from '@av/pilot';
import { encodeRoute } from '../../../../packages/client/src/route/model.ts';
import { previewQuery, previewUrl } from '../../../preview/src/features/navigation/url-state';
import { readLink, writeLink } from '../../src/core/link/index.ts';
import { reset, S } from '../../src/core/state.ts';

const clock = clockAt('Europe/Vienna', Date.UTC(2026, 7, 13, 8));
const HOUR = '2026-08-14T12:00:00Z';
const view = { model: 'auto', reference: 'agl' as const, lat: 47.1, lon: 11.3, zoom: 9.5, validTime: HOUR };
const TURNS = [
  { lat: 47.1451, lon: 11.3078 },
  { lat: 47.0608, lon: 11.247 },
  { lat: 47.1451, lon: 11.3078 }
];
const v2 = (state: Partial<Parameters<typeof previewUrl>[1]>) =>
  readLink(previewUrl('/', { ...view, ...state }).slice(1));
const v1 = () => previewQuery(writeLink(S, clock), false);
beforeEach(() => {
  reset({ t: 38 });
});

describe('a link from v1 in v2', () => {
  it('shows the same view, hour and model', () => {
    const link = v2({ model: 'gfs' });
    expect(link.camera!.at).toEqual([expect.closeTo(xy(47.1, 11.3)[0], 3), expect.closeTo(xy(47.1, 11.3)[1], 3)]);
    expect([link.at, link.model]).toEqual([Date.parse(HOUR), 'gfs']);
  });
  it('opens the same launch and chart', () => {
    for (const page of ['windgram', 'meteogram', 'sounding', 'models'] as const)
      expect(v2({ site: TURNS[0]!, view: page, full: true })).toMatchObject({ site: TURNS[0], page, tall: true });
  });
  it('opens the same route', () => {
    const { route } = v2({ route: encodeRoute(TURNS), routeAt: HOUR, routeSpeed: 27, routeSpeedMode: 'ground' });
    expect(route).toMatchObject({ start: Date.parse(HOUR), speed: kmh(27), overGround: true });
    route!.points.forEach((at, i) => {
      expect(distance(at, xy(TURNS[i]!.lat, TURNS[i]!.lon))).toBeLessThan(1.5);
    });
  });
  it('reads the default wing when v1 omits its polar', () => {
    const settings = { ratio: 8, speedKmh: 36, extraM: 10, extraSinkMs: 0, minArrival: 0 };
    const link = previewUrl('/', { ...view, glide: { from: TURNS[0]!, settings } }).slice(1);
    expect(link).not.toContain('glidePolar');
    const polar = { wing: { ratio: 8, speed: kmh(36), sink: 0 }, startHeight: 10, goalHeight: 0 };
    expect(readLink(link).glide?.polar).toEqual(polar);
    expect(readLink('?glide=47,11&glidePolar=8,36,10,0,0').glide?.polar).toEqual(polar);
  });
  it('opens the same glide', () => {
    expect(
      v2({
        glide: {
          from: TURNS[0]!,
          to: TURNS[1]!,
          mode: 'Still air',
          settings: { ratio: 9.5, speedKmh: 38, extraM: 50, extraSinkMs: 0, minArrival: 100 }
        }
      }).glide
    ).toEqual({
      from: TURNS[0],
      to: TURNS[1],
      still: true,
      polar: { wing: { ratio: 9.5, speed: kmh(38), sink: 0 }, startHeight: 50, goalHeight: 100 }
    });
  });
  it('shows the same layers', () => {
    expect(v2({ layer: 'cape-jkg' }).layer).toBe('cape');
    expect(v2({ ridge: true }).layer).toBe('ridge');
    expect(v2({ liftVisible: false }).layer).toBe('call');
    expect(v2({ xcDistance: true, xcShape: 'triangle', xcWindow: 'day', xcPolar: 'pg-comp' })).toMatchObject({
      layer: 'xc',
      xc: { shape: 'triangle', window: 'day', polar: 'pg-comp' }
    });
    expect(readLink('?layer=cape-jkg&xc=1')).toMatchObject({
      layer: 'xc',
      xc: { shape: 'open', window: 'hour', polar: 'pg-sport' }
    });
    expect(
      v2({
        windVisible: true,
        windStyle: 'barbs',
        windHeight: 1500,
        airspaceVisible: true,
        cloudsVisible: true,
        isobarsVisible: false
      })
    ).toMatchObject({
      height: { kind: 'ground', metres: 1500 },
      map: { wind: true, flow: false, marks: true, airspace: true, cloud: true, pressure: false }
    });
    expect(v2({ reference: 'msl', windHeight: 3000 }).height).toEqual({ kind: 'sea', metres: 3000 });
  });
  it('opens legacy ground routes without applying leg times of unknown origin', () => {
    const linked = v2({
      route: encodeRoute(TURNS),
      routeAt: HOUR,
      routeSpeed: 27,
      routeSpeedMode: 'ground',
      routeLegSpeeds: [21.6, 32.4],
      routeLaunchDwellS: 600
    });
    expect(linked.route).toMatchObject({ overGround: true, speed: kmh(27), start: Date.parse(HOUR), schedule: null });
  });
});
describe('a link from v2 in v1', () => {
  it('shows the same view, hour and model', () => {
    Object.assign(S.map, { x: xy(47.1, 11.3)[0], y: xy(47.1, 11.3)[1], k: 1 });
    S.model = 'gfs';
    const link = v1();
    expect(link.camera!.center).toEqual([expect.closeTo(11.3, 3), expect.closeTo(47.1, 3)]);
    expect([Date.parse(link.validTime!), link.model]).toEqual([Date.parse(HOUR), 'gfs']);
  });
  it('opens the same launch and chart', () => {
    Object.assign(S, {
      site: { ...TURNS[0], id: 'x', kind: 'launch', name: 'Kreuzjoch' },
      pane: 'launch',
      page: 'sounding',
      tall: true
    });
    expect(v1()).toMatchObject({ site: TURNS[0], view: 'sounding', full: true, route: null, glide: null });
  });
  it('opens the same route', () => {
    Object.assign(S, {
      pane: 'route',
      route: { ...S.route, points: TURNS.map(({ lat, lon }) => xy(lat, lon)), speed: kmh(27), overGround: true }
    });
    expect(v1()).toMatchObject({
      route: encodeRoute(TURNS),
      routeSpeed: 27,
      routeSpeedMode: 'ground',
      routeAt: '2026-08-14T12:00:00.000Z'
    });
  });
  it('opens the same glide', () => {
    Object.assign(S, {
      pane: 'glide',
      glide: {
        from: { at: xy(47.1451, 11.3078), spot: null },
        goal: xy(47.0608, 11.247),
        startHeight: 50,
        still: true,
        wing: null
      },
      wing: { ratio: 9.5, speed: kmh(38), sink: 0.2, goalHeight: 100 }
    });
    expect(v1().glide).toEqual({
      from: TURNS[0],
      to: TURNS[1],
      mode: 'Still air',
      settings: { ratio: 9.5, speedKmh: 38, extraM: 50, extraSinkMs: 0.2, minArrival: 100 }
    });
  });
  it('shows the same layers', () => {
    Object.assign(S.map, {
      layer: 'cape',
      wind: true,
      flow: true,
      marks: true,
      height: { kind: 'sea', metres: 3000 },
      airspace: true
    });
    expect(v1()).toMatchObject({
      layer: 'cape-jkg',
      windVisible: true,
      windStyle: 'hybrid',
      windHeight: 3000,
      reference: 'msl',
      airspaceVisible: true
    });
    Object.assign(S.map, { layer: 'ridge', height: { kind: 'surface' } });
    expect(v1()).toMatchObject({ layer: null, ridge: true, windHeight: 'surface', reference: 'msl' });
    Object.assign(S.map, { layer: 'xc' });
    S.xc = { shape: 'triangle', window: 'day', polar: 'hang-glider' };
    expect(v1()).toMatchObject({
      layer: null,
      xcDistance: true,
      xcShape: 'triangle',
      xcWindow: 'day',
      xcPolar: 'hang-glider'
    });
  });
  it('keeps schedule origin, polar and times together while older readers get the pilot speed', () => {
    const run = {
      model: 'gfs',
      cycle: Date.parse(HOUR) - 3_600_000,
      buildId: '20260814T110000Z-00000000-0000-4000-8000-000000000000'
    };
    Object.assign(S, {
      pane: 'route',
      route: {
        ...S.route,
        points: TURNS.map(({ lat, lon }) => xy(lat, lon)),
        speed: kmh(27),
        overGround: true,
        own: { speed: kmh(25), overGround: false },
        legSpeeds: [6, 9],
        launchDwellS: 600,
        scheduledStartMs: clock.ms(38),
        scheduledRun: run,
        scheduledPolar: 'pg-sport'
      }
    });
    const text = writeLink(S, clock, { run });
    expect(text).not.toMatch(/route(?:Legs|Dwell|Polar)=/);
    expect(previewQuery(text, false)).toMatchObject({
      routeSpeed: 25,
      routeSpeedMode: 'air',
      routeLegSpeeds: null,
      routeLaunchDwellS: null
    });
    expect(readLink(text).route?.schedule).toMatchObject({
      ...run,
      polar: 'pg-sport',
      launchDwellS: 600,
      legSpeeds: [6, 9]
    });
    for (const broken of [
      text.replace(run.buildId, ''),
      text.replace('routeSchedule=1,', 'routeSchedule=2,'),
      text.replace('pg-sport', 'unlisted'),
      text.replace('600,21.6', '600,0'),
      text.replace(HOUR, '2026-08-14T13:00:00Z').replace(HOUR, '2026-08-14T13:00:00Z')
    ])
      expect(readLink(broken).route?.schedule).toBeNull();
    S.t = 40;
    expect(writeLink(S, clock, { run })).not.toContain('routeSchedule=');
  });
});

describe('in both directions', () => {
  it('keeps the height reference even without the wind overlay', () => {
    for (const reference of ['agl', 'msl'] as const) {
      const above = reference === 'agl';
      S.above = above;
      for (const windHeight of ['surface', 'lift', 1500] as const) {
        const level = { kind: above ? 'ground' : 'sea', metres: 1500 };
        const height = { surface: { kind: 'surface' }, lift: { kind: 'top' }, 1500: level }[windHeight];
        for (const windVisible of [true, false]) {
          expect(v2({ reference, windHeight, windVisible })).toMatchObject({
            above,
            height,
            map: { wind: windVisible }
          });
          Object.assign(S.map, { height, wind: windVisible });
          expect(v1()).toMatchObject({ reference, windHeight, windVisible });
        }
      }
    }
  });
  it('keeps the number of days in the windgram', () => {
    for (const days of [1, 3] as const) {
      const span = `${days}d` as const;
      expect(v2({ site: TURNS[0]!, view: 'windgram', span }).span).toBe(days);
      Object.assign(S, { site: TURNS[0], pane: 'launch', page: 'windgram', span: days });
      expect(v1().span).toBe(span);
    }
  });
});
