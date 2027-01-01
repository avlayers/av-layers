/** The unified V2 3D view (`@av/route3d`): lifecycle, camera/compass/stand controls, route playback, and glide handoff. */
import { describe, expect, it, vi } from 'vitest';
import { blank, LOADING, ready } from '@av/feed';
import { xy } from '@av/pilot';
import { HOUR_METRES } from '@av/route3d/contract';
import { assessAt, S } from '@av/state/testing';
import { isScreenLoading } from '../src/map/loading.ts';
import { mapStage } from '../src/map/stage.ts';
import { buildFlightTrack, elapsedForMetres, interpolateTrackByTime } from '../../../packages/route3d/src/track.ts';
import { route3dController } from '../src/relief/bridge.ts';
import { openView } from '../src/relief/open.ts';
import { changed, find, go, has, open, pass, press, route3dStub, said, settle, tap, use } from './app.ts';

const compass = (): number =>
  Number(/rotate\((-?\d+)/.exec(find('[data-act=north] g').getAttribute('transform') ?? '')?.[1] ?? 0);

describe('opens and closes', () => {
  it('does not wait for the flat map overlay when rain is enabled in 3D', async () => {
    await open();
    S.map.cloud = false;
    await go('relief');
    S.map.rain = true;
    await settle();
    expect(isScreenLoading()).toBe(false);
  });

  it('distinguishes loading and partial airspace from a clear sky on points and routes', async () => {
    use(changed({ airspace: () => LOADING }));
    await open();
    S.map.airspace = true;
    await go('relief');
    expect(find('.relief-lack').textContent).toContain('Loading airspace');
    use(changed({ airspace: () => ready([], LOADING) }));
    await settle();
    expect(find('.relief-lack').textContent).toContain('Partial airspace');
    S.map.airspace = false;
    await settle();
    expect(document.querySelector('.relief-lack')?.textContent ?? '').not.toContain('airspace');
    S.map.airspace = true;
    use(changed({ airspace: () => blank('failed') }));
    await go('relief', 'route', 'route-load:stubai', 'relief');
    expect(find('.relief-lack').textContent).toContain('No airspace data');
    use(changed({ airspace: () => ready([]) }));
    await settle();
    expect(document.querySelector('.relief-lack')?.textContent ?? '').not.toContain('airspace');
  });

  it('warns while loaded walls wait for terrain, on bare ground and when terrain reloads', async () => {
    await open('open:elfer');
    S.map.airspace = true;
    await go('relief');
    const gap = () => document.querySelector('.relief-lack')?.textContent ?? '';
    expect(route3dStub.data!.airspace.some(z => z.floorAgl || z.ceilingAgl)).toBe(true);
    expect(gap()).toContain('Loading airspace');
    route3dStub.callbacks!.onGround!('partial');
    await settle();
    expect(gap()).toContain('Partial airspace');
    expect(gap()).not.toContain('No terrain data');
    route3dStub.callbacks!.onGround!('ready');
    await settle();
    expect(gap()).not.toContain('airspace');
    route3dStub.callbacks!.onGround!('loading');
    await settle();
    expect(gap()).toContain('Loading airspace');
    route3dStub.callbacks!.onGround!('absent');
    await settle();
    expect(gap()).toContain('Partial airspace');
    expect(gap()).toContain('No terrain data');
  });

  it('keeps the forecast and airspace gaps visible when the ground fails and recovers', async () => {
    use(changed({ airspace: () => blank('failed'), week: () => blank('failed') }));
    await open();
    S.map.airspace = true;
    await go('relief');
    const gaps = () => find('.relief-lack').textContent;
    expect(gaps()).toBe('No forecast · No airspace data');
    route3dStub.callbacks!.onGround!('absent');
    await settle();
    expect(gaps()).toBe('No terrain data · No forecast · No airspace data');
    S.map.airspace = false;
    await settle();
    expect(gaps()).toBe('No terrain data · No forecast');
    route3dStub.callbacks!.onGround!('ready');
    await settle();
    expect(gaps()).toBe('No forecast');
  });

  it('omits an unknown map elevation and AGL lift until the ground loads, including at sea level', async () => {
    use(changed({ relief: () => LOADING }));
    await open();
    S.above = true;
    await go('relief');
    expect(route3dStub.data?.turnpoints[0]?.distLabel).toBe('');
    expect(route3dStub.data?.samples.every(s => s.topM === null)).toBe(true);
    use(changed({ relief: () => ready({ at: () => 0 }) }));
    await settle();
    expect(route3dStub.data?.turnpoints[0]?.distLabel).toContain('0');
  });

  it('ends the full feed draw even when the 3D data is unchanged', async () => {
    const calls: string[] = [];
    use(changed({ beginDraw: () => calls.push('begin'), endDraw: () => calls.push('end') }));
    await open('open:elfer', 'relief');
    calls.length = 0;
    await settle();
    expect(calls).toEqual(['begin', 'end']);
  });

  it('stops the flat map clock before entering the point viewer', async () => {
    await open('play');
    expect(S.play).toBe(true);
    await go('relief');
    expect(S.play).toBe(false);
    await go('relief');
    const t = S.t;
    await pass(1000);
    expect([S.play, S.t]).toEqual([false, t]);
  });

  it('pauses the point clock on Share and ignores a late viewer tick', async () => {
    await open('open:elfer', 'relief', 'relief-play');
    const { metres, callbacks } = route3dStub;
    const hour = S.t;
    expect(route3dStub.playing).toBe(true);
    await tap('[data-act="show:share"]');
    callbacks!.onMetresChange!(metres + HOUR_METRES, 0);
    await settle();
    expect([S.full, S.t, route3dStub.playing]).toEqual(['share', hour, false]);
    await go('shut', 'relief-play');
    callbacks!.onMetresChange!(metres + HOUR_METRES, 0);
    await settle();
    expect([S.t, route3dStub.playing]).toEqual([hour + 1, true]);
  });

  it('keeps viewer ticks playing and pauses on a keyboard hour or a new day', async () => {
    await open('open:elfer', 'relief', 'relief-play');
    const tick = route3dStub.callbacks!.onMetresChange!;
    const first = route3dStub.metres;
    const t = S.t;
    tick(first + HOUR_METRES, 0);
    await settle();
    expect([S.t, route3dStub.playing]).toEqual([t + 1, true]);
    await press('ArrowRight');
    expect([S.t, route3dStub.playing, route3dStub.metres]).toEqual([t + 2, false, first + 2 * HOUR_METRES]);
    tick(first + HOUR_METRES + 1, 0);
    await settle();
    expect(S.t).toBe(t + 2);
    await go('relief-play', 'day:3');
    expect([S.t, route3dStub.playing]).toEqual([t + 2 + 72, false]);
    tick(first + 1, 0);
    await settle();
    expect(S.t).toBe(t + 2 + 72);
    const hour = route3dStub.data!.anchors.find(a => a.id.startsWith('hr-'))!;
    await go(`relief-anchor:${hour.id}`);
    expect([S.t, route3dStub.metres]).toEqual([Number(hour.id.slice(3)), hour.metres]);
  });

  it('opens and closes via the 3D button and back navigation, covering the flat map cleanly', async () => {
    await open('open:elfer', 'relief');
    expect([S.relief, mapStage()!.marks.inert, has('.route3d-stage')]).toEqual(['open', true, true]);
    expect(route3dController()).not.toBeNull();
    await go('relief');
    expect([S.relief, S.pane, mapStage()!.marks.inert, route3dStub.disposed]).toEqual([null, 'launch', false, true]);
    await go('relief', 'back');
    expect([S.relief, S.pane]).toEqual([null, 'launch']);
    await open('relief', 'open:elfer', 'back');
    expect([S.relief, S.pane]).toEqual(['open', null]);
    await go('back');
    expect(S.relief).toBeNull();
  });

  it('reports a failure toast and closes relief if WebGL initialization fails', async () => {
    route3dStub.failNext = true;
    await open('open:elfer', 'relief');
    expect([S.relief, said.length]).toEqual([null, 1]);
  });

  it('shows the wind and gust that the launch pane judges', async () => {
    await open('open:elfer', 'relief');
    const { samples } = route3dStub.data!;
    const facts = samples.map(({ timeMs }) => assessAt(S.site!, timeMs).facts!);
    expect(facts.length).toBeGreaterThan(5);
    samples.forEach(({ windU, windV, gustMps }, i) => {
      expect(Math.hypot(windU!, windV!)).toBeCloseTo(facts[i]!.wind!.speed);
      expect(gustMps).toBe(facts[i]!.gust);
    });
  });

  it('dismisses Layers on a 3D tap before allowing route edits', async () => {
    await open('route', 'route-load:stubai', 'relief', 'layers');
    const points = S.route.points;
    expect(S.isPicking).toBe(true);
    route3dStub.callbacks!.onTerrainTap!(47.3, 11.2);
    await settle();
    expect(S.isPicking).toBe(false);
    expect(S.route.points).toBe(points);
    await go('layers');
    const mark = route3dStub.data!.landmarks.find(({ kind }) => kind === 'launch')!;
    route3dStub.callbacks!.onLandmarkClick!(mark);
    await settle();
    expect(S.isPicking).toBe(false);
    expect(S.route.points).toBe(points);
  });

  it('opens a launch tapped in 3D', async () => {
    await open('open:elfer', 'relief');
    const other = route3dStub.data!.landmarks.find(({ kind, id }) => kind === 'launch' && id !== 'launch-elfer')!;
    route3dStub.callbacks!.onLandmarkClick!(other);
    await settle();
    expect([S.relief, openView().spot?.id]).toEqual(['open', other.id.slice('launch-'.length)]);
  });

  it('closes 3D when starting route drawing but stays open for airspace cross-section', async () => {
    await open('open:elfer', 'relief', 'zone:');
    expect(S.relief).toBe('open');
    await open('route', 'relief', 'route-draw');
    expect(S.relief).toBeNull();
  });
});

describe('camera, compass, and stand perspective', () => {
  it('updates compass needle on camera rotation and resets north', async () => {
    await open('open:elfer', 'relief');
    await go('relief-step:40,0');
    expect(compass()).not.toBe(0);
    await go('north');
    expect(compass()).toBe(0);
  });

  it('toggles View from launch (stand) cleanly on and off and stays synced with camera modes', async () => {
    await open('open:elfer', 'relief');
    expect(find('[data-act=stand]').getAttribute('aria-pressed')).toBe('false');
    await go('stand');
    expect([S.fromLaunch, route3dStub.mode, find('[data-act=stand]').getAttribute('aria-pressed')]).toEqual([
      true,
      'stand',
      'true'
    ]);
    await go('stand');
    expect([S.fromLaunch, route3dStub.mode, find('[data-act=stand]').getAttribute('aria-pressed')]).toEqual([
      false,
      'overview',
      'false'
    ]);
    await go('stand');
    await go('relief-aim');
    expect([S.fromLaunch, route3dStub.mode]).toEqual([false, 'overview']);
  });

  it('restores the flat map section when leaving without panning, and follows when panned away', async () => {
    await open('open:elfer');
    const before = [S.map.x, S.map.y] as const;
    await go('relief', 'relief');
    expect([S.map.x, S.map.y]).toEqual(before);

    await go('relief');
    const far = xy(47.31, 11.45);
    route3dStub.callbacks?.onCameraChange?.({
      mode: 'free',
      northDeg: 0,
      middleLat: 47.31,
      middleLon: 11.45
    });
    await go('relief');
    expect(Math.hypot(S.map.x - far[0], S.map.y - far[1])).toBeLessThan(5);
  });

  it('handles keyboard navigation and closes on Escape', async () => {
    await open('open:elfer', 'relief');
    await press('ArrowRight', { shiftKey: true });
    expect(route3dStub.mode).toBe('free');
    await press('Escape');
    expect(S.relief).toBeNull();
  });
});

describe('route 3D fly-along & glide handoff', () => {
  it('names the launch a route starts from once', async () => {
    await open('route', 'route-load:stubai', 'relief');
    const { landmarks, turnpoints } = route3dStub.data!;
    expect(turnpoints[0]!.name).toBe('Kreuzjoch');
    expect(landmarks.filter(({ kind }) => kind === 'launch').map(({ name }) => name)).toEqual(['Elfer', 'Habicht']);
  });

  it('mounts the unified Flight Console in route mode with Fly/Pause, speed cycling, Turnpoints, and Display options', async () => {
    await open('route', 'route-load:stubai', 'relief');
    expect(route3dStub.data?.mode).toBe('route');
    expect(has('.r3d-console')).toBe(true);
    expect(S.play).toBe(false);

    await tap('.r3d-play');
    expect([S.play, route3dStub.playing]).toEqual([true, true]);

    expect(has('.r3d-speed')).toBe(false);
    await tap('.r3d-fold');
    await tap('.r3d-speed');
    expect(find('.r3d-speed').textContent).toBe('64×');

    await tap('[aria-label="3D display"]');
    expect(has('.r3d-pop-opts .credit')).toBe(true);
    await press('Escape');
    expect([has('.r3d-pop-opts'), S.relief]).toEqual([false, 'open']);
    await tap('[aria-label="3D display"]');
    await go('back');
    expect([has('.r3d-pop-opts'), S.relief]).toEqual([false, 'open']);

    await go('relief');
    expect(S.relief).toBeNull();
  });

  it('hands a playing route to 3D and stops it when closing', async () => {
    await open('route', 'route-load:stubai', 'play');
    expect(S.play).toBe(true);
    await go('relief');
    expect([S.play, route3dStub.playing]).toEqual([true, true]);
    await go('relief');
    await pass(1000);
    expect(S.play).toBe(false);
  });

  it('ends a 3D flight with its controller, leaving the flat map ready to play', async () => {
    await open('route', 'route-load:stubai', 'relief');
    await tap('.r3d-play');
    expect(S.play).toBe(true);
    await go('relief');
    await pass(1000);
    expect([S.play, route3dStub.disposed]).toEqual([false, true]);
    await go('play');
    expect(S.play).toBe(true);
  });

  it('moves the wing with the 2D line and flies over every turnpoint', async () => {
    await open('route', 'route-load:stubai', 'relief');
    const { samples, turnpoints } = route3dStub.data!;
    for (const { lat, lon, metres } of turnpoints) {
      const at = samples.find(s => Math.abs(s.metres - metres) < 1)!;
      expect([at.lat, at.lon]).toEqual([expect.closeTo(lat, 4), expect.closeTo(lon, 4)]);
    }
    route3dController()!.setState({ cameraMode: 'free' });
    S.route.along = turnpoints[1]!.metres;
    await settle();
    expect(route3dStub.metres).toBeCloseTo(turnpoints[1]!.metres, 0);
    expect(route3dStub.mode).toBe('chase');
    route3dController()!.setState({ cameraMode: 'free' });
    S.route.along = null;
    await settle();
    expect(route3dStub.mode).toBe('free');
  });

  /** Seconds between the fly-along's clock and the planner's at each turnpoint, and whether it ever steps back. */
  const clockOff = () => {
    const { samples, totalMetres, launchDwellS, way, airspeedMps, sinkMps, turnpoints } = route3dStub.data!;
    const track = buildFlightTrack(samples, totalMetres, launchDwellS, way, airspeedMps, sinkMps);
    const back = track.points.some((p, i) => i > 0 && p.timeMs < track.points[i - 1]!.timeMs);
    return {
      back,
      off: turnpoints.map(({ metres, timeMs }) =>
        Math.round((interpolateTrackByTime(track, elapsedForMetres(track, metres)).timeMs - timeMs) / 1000)
      )
    };
  };

  it("keeps the planner's clock at every turnpoint of the fly-along", async () => {
    await open('route', 'route-load:stubai', 'relief');
    // On main the first turnpoint after launch read 219 s early.
    expect(clockOff()).toEqual({ back: false, off: [0, 0, 0, 0] });
  });

  it("climbs out for the planner's dwell, and for none once its schedule lapses", async () => {
    await open('route', 'route-page:xc', 'route-xc:fai', 'relief');
    expect(S.route.launchDwellS).toBeGreaterThan(0);
    expect(route3dStub.data!.launchDwellS).toBeCloseTo(S.route.launchDwellS, 6);
    expect(clockOff().back).toBe(false);
    expect(clockOff().off.every(off => off === 0)).toBe(true);
    S.model = 'gfs';
    await settle();
    expect([route3dStub.data!.launchDwellS, S.route.launchDwellS > 0]).toEqual([0, true]);
    expect(clockOff().back).toBe(false);
    expect(clockOff().off.every(off => off === 0)).toBe(true);
  });

  it('reads the height of a circling wing as it climbs', async () => {
    await open('route', 'route-load:stubai', 'relief');
    const at = { metres: 0, timeMs: 0, groundM: 1000, groundSpeedMps: 10, headingDeg: 0, courseDeg: 0, varioMps: null };
    const still = { glideRatio: null, windSpeedMps: 3, windFromDeg: 180, verdict: 'ok' as const };
    await pass(200);
    const measure = vi.spyOn(mapStage()!, 'measure');
    const strip = async (altM: number) => {
      route3dStub.callbacks!.onTelemetry!({ ...at, ...still, altM, aglM: altM - 1000, phase: 'thermal' });
      await pass(100);
      return find('.r3d-strip').textContent;
    };
    try {
      expect(await strip(1500)).not.toBe(await strip(2500));
      expect(measure).not.toHaveBeenCalled();
    } finally {
      measure.mockRestore();
    }
  });

  it('passes glide path and draped ground overlay in Glide 3D mode without NaN elevations', async () => {
    await open('open:elfer', 'glide');
    const [x, y] = S.site!.at;
    await go(`tap:${x + 3},${y + 3}`, 'relief');
    const { mode, landmarks, glidePath, groundOverlay } = route3dStub.data!;
    expect(mode).toBe('point');
    expect(landmarks.every(lm => Number.isFinite(lm.elevM))).toBe(true);
    expect(glidePath!.length).toBeGreaterThan(1);
    expect(glidePath!.every(at => Number.isFinite(at.altM) && Number.isFinite(at.groundM))).toBe(true);
    const [west, south, east, north] = groundOverlay!.bounds;
    const { lat, lon } = glidePath![0]!;
    expect([west < lon, lon < east, south < lat, lat < north]).toEqual([true, true, true, true]);
    await go('relief');
    expect(S.relief).toBeNull();
  });
});
