/** A link opens the same place, hour, route or glide in v1 and v2. */
import { beforeEach, describe, expect, it } from 'vitest';
import { clockAt } from '@av/feed';
import { distance, GLIDE_RANGES, IMPERIAL, kmh, METRIC, toKmh, WING_RANGES, xy, type Units } from '@av/pilot';
import { glideWing, NEW_GLIDE, reset, S } from '@av/state/testing';
import { readLink, writeLink } from '@av/state/link';
import { GLIDE_DEFAULT_POLAR, GLIDE_POLAR_RANGES } from '@av/versions';
import { decodeRoute, encodeRoute } from '../../../../packages/client/src/route/model.ts';
import { previewQuery, previewUrl } from '../../../preview/src/features/navigation/url-state';
import { follow } from '../../src/places/follow.ts';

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
    route!.points.forEach((at, i) => expect(distance(at, xy(TURNS[i]!.lat, TURNS[i]!.lon))).toBeLessThan(1.5));
    const long = encodeRoute([0, 4.495].map(lon => ({ lat: 0, lon })));
    expect([decodeRoute(long)?.length, v2({ route: long }).route?.points.length]).toEqual([2, 2]);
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
      xc: { shape: 'triangle', window: 'day', polar: 'pg-comp', hatches: true }
    });
    expect(v2({ xcDistance: true, xcHatches: false })).toMatchObject({
      layer: 'xc',
      xc: { shape: 'open', window: 'day', polar: 'pg-sport', hatches: false }
    });
    expect(readLink('?layer=cape-jkg&xc=1')).toMatchObject({ layer: 'xc', xc: { window: 'day', hatches: true } });
    expect(readLink('?xc=1&xcWin=hour&xcHaz=0')).toMatchObject({ layer: 'xc', xc: { window: 'hour', hatches: false } });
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
        ...NEW_GLIDE,
        from: { at: xy(47.1451, 11.3078), spot: null },
        goal: xy(47.0608, 11.247),
        startHeight: 50,
        isWindless: true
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
    S.xc = { shape: 'triangle', window: 'day', polar: 'hang-glider', hatches: false, start: 'day' };
    expect(v1()).toMatchObject({
      layer: null,
      xcDistance: true,
      xcShape: 'triangle',
      xcWindow: 'day',
      xcPolar: 'hang-glider',
      xcHatches: false
    });
    S.xc = { ...S.xc, hatches: true };
    expect(v1()).toMatchObject({ xcDistance: true, xcHatches: true });
  });
  it('keeps schedule origin, polar and times together while older readers get the pilot speed', () => {
    const run = {
      model: 'gfs',
      cycle: Date.parse(HOUR) - 3_600_000,
      buildId: '20260814T110000Z-00000000-0000-4000-8000-000000000000'
    };
    const scheduled = (scheduledRun: typeof run, model: string | null = null) => {
      const route = {
        ...S.route,
        points: TURNS.map(({ lat, lon }) => xy(lat, lon)),
        speed: kmh(27),
        overGround: true,
        own: { speed: kmh(25), overGround: false },
        legSpeeds: [6, 9],
        launchDwellS: 600,
        scheduledStartMs: clock.ms(38),
        scheduledRun,
        scheduledPolar: 'pg-sport' as const
      };
      reset({ t: 38, model, pane: 'route', route });
      return writeLink(S, clock, { run: scheduledRun });
    };
    const text = scheduled(run);
    expect(text).not.toMatch(/route(?:Legs|Dwell|Polar)=/);
    const fallback = {
      route: encodeRoute(TURNS),
      routeSpeed: 25,
      routeSpeedMode: 'air',
      routeLegSpeeds: null,
      routeLaunchDwellS: null
    };
    expect(previewQuery(text, false)).toMatchObject({ ...fallback, routeAt: '2026-08-14T12:00:00.000Z' });
    expect(readLink(text).route?.schedule).toMatchObject({
      ...run,
      polar: 'pg-sport',
      launchDwellS: 600,
      legSpeeds: [6, 9]
    });

    const sampleRun = { ...run, buildId: 'sample' };
    const sampleText = scheduled(sampleRun, 'gfs');
    expect(readLink(sampleText).route?.schedule).toMatchObject({ ...sampleRun, polar: 'pg-sport' });
    expect(previewQuery(sampleText, false)).toMatchObject({ ...fallback, model: 'gfs' });

    for (const [from, to] of [
      [run.buildId, ''],
      [run.buildId, 'build-1'],
      ['routeSchedule=1,gfs,', 'routeSchedule=1,,'],
      [String(run.cycle), ''],
      [String(run.cycle), '12345'],
      ['routeSchedule=1,', 'routeSchedule=2,'],
      ['routeSchedule=1,', 'routeSchedule=0,'],
      ['pg-sport', 'unlisted'],
      ['600,21.6', '600,0'],
      [',600,', ',50000,'],
      [',21.6,32.4', ',21.6'],
      [HOUR, '2026-08-14T13:00:00Z'],
      [`routeAt=${HOUR}&`, ''],
      ['routeSpeed=25&', ''],
      ['32.4', `${'25,'.repeat(80)}32.4`]
    ] as const) {
      const { route } = readLink(text.replaceAll(from, to));
      expect([route?.schedule, route?.points.length], `${from}->${to}`).toEqual([null, TURNS.length]);
    }
    S.t = 40;
    expect(writeLink(S, clock, { run: sampleRun })).not.toContain('routeSchedule=');
  });
});

describe('in both directions', () => {
  it('keeps manual ground speed routes intact and strips legacy untrusted legs/dwell across v1 and v2', () => {
    const base = { route: encodeRoute(TURNS), routeAt: HOUR, routeSpeed: 27, routeSpeedMode: 'ground' as const };
    for (const [extra, suffix] of [
      [{}, ''],
      [{ routeLegSpeeds: [21.6, 32.4], routeLaunchDwellS: 600 }, '&routePolar=pg-sport']
    ] as const) {
      reset({ t: 38 });
      const inV2 = readLink(`${previewUrl('/', { ...view, ...base, ...extra }).slice(1)}${suffix}`);
      expect(inV2.route).toMatchObject({ start: Date.parse(HOUR), speed: kmh(27), overGround: true, schedule: null });
      follow({ ...inV2, at: null, route: { ...inV2.route!, start: null } });
      expect([S.route.legSpeeds, S.route.launchDwellS, S.route.scheduledRun, S.route.scheduledPolar]).toEqual([
        null,
        0,
        null,
        null
      ]);
      const back = writeLink(S, clock);
      expect(back).not.toMatch(/route(?:Schedule|Legs|Dwell|Polar)=/);
      expect(previewQuery(back, false)).toMatchObject({
        ...base,
        routeAt: '2026-08-14T12:00:00.000Z',
        routeLegSpeeds: null,
        routeLaunchDwellS: null
      });
    }
  });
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
  it('preserves Glide height, wing and precision across v1, v2 and re-shares', () => {
    const [ratio, speedKmh, extraM, extraSinkMs, minArrival] = GLIDE_DEFAULT_POLAR;
    const defaultSettings = { ratio, speedKmh, extraM, extraSinkMs, minArrival };
    type V1Settings = typeof defaultSettings;
    const wire = (n: number) => Math.round(n * 100) / 100;
    const expectPolar = (
      p: { wing: { ratio: number; speed: number; sink: number }; startHeight: number; goalHeight: number },
      e: V1Settings,
      label: string
    ) => {
      const got = [p.wing.ratio, wire(toKmh(p.wing.speed)), p.startHeight, p.wing.sink, p.goalHeight];
      expect(got, label).toEqual([e.ratio, e.speedKmh, e.extraM, e.extraSinkMs, e.minArrival].map(wire));
      expect(p.wing.speed, `${label} m/s`).toBeCloseTo(kmh(wire(e.speedKmh)), 9);
    };

    const repro = '?glide=47,11&glidePolar=8,36.64,2500,0.25,100';
    const reproExpected: V1Settings = { ratio: 8, speedKmh: 36.64, extraM: 2500, extraSinkMs: 0.25, minArrival: 100 };
    expect(GLIDE_POLAR_RANGES).toEqual([
      WING_RANGES.ratio,
      WING_RANGES.speed.map(v => wire(toKmh(v))),
      GLIDE_RANGES.start,
      WING_RANGES.sink,
      GLIDE_RANGES.goal
    ]);
    expect(previewQuery(repro, false).glide!.settings).toEqual(reproExpected);
    expectPolar(readLink(repro).glide!.polar, reproExpected, 'repro v2');

    const cases: readonly {
      name: string;
      settings: V1Settings;
      still?: boolean;
      v1Units?: Parameters<typeof previewUrl>[1]['units'];
      v2Units?: Units;
      personalWing?: { ratio: number; speed: number; sink: number; goalHeight: number };
      expectOmittedInV1?: boolean;
    }[] = [
      { name: 'repro', settings: reproExpected },
      ...[0, 1500, 2000, 3000].map(h => ({
        name: `${h} m`,
        settings: { ratio: 8, speedKmh: 36, extraM: h, extraSinkMs: 0, minArrival: 0 }
      })),
      {
        name: 'high ratio',
        settings: { ratio: 20, speedKmh: 80, extraM: 2800, extraSinkMs: 5, minArrival: 1000 },
        still: true
      },
      {
        name: 'mixed display units',
        settings: { ratio: 9.25, speedKmh: 36.64, extraM: 2500, extraSinkMs: 0.25, minArrival: 304.8 },
        v1Units: { system: 'imperial', climb: 'm/s', wind: 'km/h' },
        v2Units: { ...IMPERIAL, climb: 'm/s', wind: 'm/s' }
      },
      {
        name: 'personal wing close to linked',
        settings: { ratio: 8, speedKmh: 36.15, extraM: 2500, extraSinkMs: 0.24, minArrival: 100 },
        personalWing: { ratio: 8, speed: kmh(36), sink: 0.2, goalHeight: 100 }
      },
      {
        name: 'personal wing omitted defaults',
        settings: defaultSettings,
        personalWing: { ratio: 11.5, speed: kmh(44), sink: 0.4, goalHeight: 150 },
        expectOmittedInV1: true
      }
    ];

    for (const c of cases) {
      reset({ t: 38, units: c.v2Units ?? METRIC, ...(c.personalWing ? { wing: { ...c.personalWing } } : {}) });
      const ownWing = { ...S.wing };
      const v1Search = (settings: V1Settings) =>
        previewUrl('/', {
          ...view,
          ...(c.v1Units ? { units: c.v1Units } : {}),
          glide: { from: TURNS[0]!, to: TURNS[1]!, ...(c.still ? { mode: 'Still air' as const } : {}), settings }
        }).slice(1);

      const fromV1 = v1Search(c.settings);
      if (c.expectOmittedInV1) expect(fromV1, c.name).not.toContain('glidePolar');
      follow({ ...readLink(fromV1), at: null });
      const active = glideWing(S);
      const polar = { wing: active, startHeight: S.glide.startHeight, goalHeight: active.goalHeight };
      expectPolar(polar, c.settings, `${c.name} v1->v2`);
      expect([S.glide.isWindless, S.wing], c.name).toEqual([Boolean(c.still), ownWing]);

      const backInV1 = previewQuery(writeLink(S, clock), false).glide!;
      const gotV1 = [backInV1.settings ?? defaultSettings, backInV1.mode === 'Still air'];
      expect(gotV1, `${c.name} v2->v1`).toEqual([c.settings, Boolean(c.still)]);
      const resharedV1 = v1Search(backInV1.settings ?? defaultSettings);
      if (c.expectOmittedInV1) expect(resharedV1, `${c.name} reshare`).not.toContain('glidePolar');
      const backInV2 = readLink(resharedV1).glide!;
      expectPolar(backInV2.polar, c.settings, `${c.name} v1->v2->v1->v2`);
      expect(backInV2.still, `${c.name} final still`).toBe(Boolean(c.still));

      const s = c.settings;
      const from = { at: xy(TURNS[0]!.lat, TURNS[0]!.lon), spot: null };
      const goal = xy(TURNS[1]!.lat, TURNS[1]!.lon);
      const wing = { ratio: s.ratio, speed: kmh(s.speedKmh), sink: s.extraSinkMs, goalHeight: s.minArrival };
      reset({
        t: 38,
        units: c.v2Units ?? METRIC,
        pane: 'glide',
        wing,
        glide: { ...NEW_GLIDE, from, goal, startHeight: s.extraM, isWindless: Boolean(c.still) }
      });
      expect(S.glide.wing, `${c.name} dir2 own wing`).toBeNull();
      const inV1 = previewQuery(writeLink(S, clock), false).glide!;
      expect(inV1.settings ?? defaultSettings, `${c.name} dir2 v2->v1`).toEqual(s);
      expectPolar(readLink(v1Search(inV1.settings ?? defaultSettings)).glide!.polar, s, `${c.name} dir2 v2->v1->v2`);
    }
  });
});
