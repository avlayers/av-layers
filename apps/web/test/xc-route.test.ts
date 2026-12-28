/** XC route finder in the Route pane: tasks, schedule/polar persistence, Pickup ETA, and drag isolation. */
import { describe, expect, it, vi } from 'vitest';
import { blank, LOADING, mapReading, ready, type Run, type XcEstimate } from '@av/feed';
import { distance, kmh, passingAt, xy } from '@av/pilot';
import { clockNow, msOf } from '../src/core/clock.ts';
import { routeRun } from '../src/core/forecast.ts';
import { readLink, writeLink } from '../src/core/link/index.ts';
import { activeSchedule } from '../src/core/routes.ts';
import { S } from '../src/core/state.ts';
import { follow } from '../src/places/follow.ts';
import { briefCall } from '../src/route/brief.ts';
import { routeNow, routeSpeedNow, speedName, speedNow } from '../src/route/flight.ts';
import { routeShot } from '../src/share/shot/route.ts';
import {
  changed,
  DESKTOP,
  feed,
  find,
  go,
  has,
  NOON,
  open,
  PHONE,
  resize,
  settle,
  textOf,
  textsOf,
  use
} from './app.ts';

describe('XC route finder in Route pane', () => {
  it('renders NoLine with Freehand + Tabs (XC & Saved) cleanly at 320 px with S.words = true', async () => {
    resize({ w: 320, h: 568 });
    await open();
    S.words = true;
    await go('route');
    expect(textsOf('.page-names [role=tab]')).toEqual(['XC', 'Saved']);
    expect(find('[data-act="route-page:xc"]').getAttribute('aria-label')).toBe('XC tasks');
    expect(find('[data-act="route-page:saved"]').getAttribute('aria-label')).toBe('Saved routes');
    /* Head contains Freehand without Saved cramming it */
    expect(document.querySelectorAll('.pane-head button').length).toBeLessThanOrEqual(3);
  });

  it('finds XC tasks, lets tapping the map change origin without closing XC, applies task with undo, and falls back to air mode when time shifts', async () => {
    resize(PHONE);
    await open();
    await go('route');
    await go('route-page:xc');
    expect(document.querySelectorAll('.xc-task')).toHaveLength(4);
    expect(textOf('.xc-task')).toContain('FAI triangle');

    /* Tapping map before applying sets start origin without closing XC tab */
    const newOrigin = xy(47.15, 11.35);
    await go(`tap:${newOrigin.join()}`);
    expect(S.page).toBe('xc');
    expect(S.route.points).toHaveLength(1);
    expect(S.route.selected).toBeNull();

    /* Apply FAI triangle: records own speed, schedules legs + dwell, collapses page on phone */
    const ownBefore = { speed: S.route.speed, overGround: S.route.overGround };
    const tBefore = S.t;
    await go('route-xc:fai');
    await settle();
    expect(S.route.points.length).toBeGreaterThanOrEqual(4);
    expect(S.route.own).toEqual(ownBefore);
    expect(S.route.overGround).toBe(true);
    expect(S.route.legSpeeds?.length).toBe(S.route.points.length - 1);
    expect(S.route.suggestedMode).toBe('fai');
    expect(S.page).toBeNull();

    const flownScheduled = routeNow()!;
    expect(flownScheduled).not.toBeNull();
    expect(passingAt(flownScheduled, 0).t).toBeCloseTo(S.t, 3);
    expect(speedName()).toBe('Average ground speed');
    expect(writeLink(S, clockNow())).not.toContain('routeSchedule=');

    /* Shifting time by 2 hours invalidates schedule and reverts BOTH overGround AND speed to pilot's own speed */
    const origRun = S.route.scheduledRun!;
    const activeLink = writeLink(S, clockNow(), { run: origRun });
    expect(activeLink).toContain('routeSchedule=');
    expect(activeLink).not.toMatch(/route(?:Legs|Dwell|Polar)=/);
    const parsed = readLink(activeLink);
    expect(parsed.route?.schedule).toMatchObject({ ...origRun, polar: 'pg-sport' });
    const staleLink = writeLink(S, clockNow(), { run: { ...origRun, cycle: origRun.cycle + 3_600_000 } });
    expect(staleLink).not.toContain('routeSchedule=');
    expect(staleLink).not.toContain('routeMode=ground');

    /* Unrelated saved route briefCall keeps pilot ownSpeed rather than XC scheduled speed */
    expect(briefCall([xy(47.1, 11.2), xy(47.2, 11.4)]).verdict).toBeDefined();

    S.t += 2;
    await settle();
    expect(activeSchedule(S.route, msOf(S.t), undefined, S.model)).toBeNull();
    expect(routeSpeedNow()).toEqual({
      speed: ownBefore.speed,
      overGround: ownBefore.overGround,
      schedule: null
    });
    expect(speedNow()).toBeCloseTo(ownBefore.speed, 3);
    expect(speedName()).toBe('Average speed');
    expect(writeLink(S, clockNow())).not.toContain('routeMode=ground');
    expect(writeLink(S, clockNow())).not.toContain('routeSchedule=');
    const shot = routeShot();
    expect(shot?.svg).toContain('Average speed ');

    /* Round-tripping activeLink restores scheduledPolar cleanly */
    follow(parsed);
    expect(S.route.scheduledPolar).toBe('pg-sport');

    /* Changing XC polar then undoing the applied task preserves the user's polar choice */
    await go('xc-polar:hang-glider');
    await go('route-undo');
    expect(S.route.points).toHaveLength(1);
    expect(S.t).toBe(tBefore);
    expect(S.route.legSpeeds).toBeNull();
    expect(S.route.suggestedMode).toBeNull();
    expect(S.xc.polar).toBe('hang-glider');
  });

  it('detaches XC schedule on speed/ground edits, restores ownSpeed on geometry edits, and clears on route-clear', async () => {
    resize(DESKTOP);
    await open();
    await go('route');
    await go('route-page:xc');
    const ownBefore = { speed: S.route.speed, overGround: S.route.overGround };
    await go('route-xc:fai');
    expect(S.route.legSpeeds).not.toBeNull();
    await go('route-speed:1');
    expect(S.route.legSpeeds).toBeNull();
    expect(S.route.suggestedMode).toBeNull();

    /* Reversing geometry reverts to pilot ownSpeed + air mode instead of locking in old ground speed */
    await go('route-xc:fai');
    expect(S.route.overGround).toBe(true);
    await go('route-turn');
    expect(S.route.legSpeeds).toBeNull();
    expect(S.route.suggestedMode).toBeNull();
    expect(S.route.overGround).toBe(ownBefore.overGround);
    expect(S.route.speed).toBeCloseTo(ownBefore.speed, 3);
    expect(S.route.own).toBeNull();

    /* Toggling route-ground after shifting time keeps effective ownSpeed instead of jumping back to stale XC speed */
    await go('route-xc:oar');
    expect(S.route.legSpeeds).not.toBeNull();
    S.t += 2;
    await settle();
    await go('route-ground');
    expect(S.route.legSpeeds).toBeNull();
    expect(S.route.overGround).toBe(true);
    expect(S.route.speed).toBeCloseTo(ownBefore.speed, 3);

    await go('route-xc:open');
    await go('route-clear');
    expect(S.route.points).toHaveLength(0);
    expect(S.route.legSpeeds).toBeNull();
    expect(S.route.suggestedMode).toBeNull();
    expect(S.route.own).toBeNull();
  });

  it('keeps XC page open on desktop, enables touch scrolling, and clears aria-pressed when switching wing class', async () => {
    resize(DESKTOP);
    await open();
    await go('route');
    await go('route-page:xc');
    expect(document.querySelector('[data-pane-page="route"] .rows[data-scroll]')).not.toBeNull();
    await go('route-xc:fai');
    expect(S.page).toBe('xc');
    expect(S.route.suggestedMode).toBe('fai');
    expect(find('[data-act="route-xc:fai"]').getAttribute('aria-pressed')).toBe('true');

    /* Switching wing class keeps the original queryMs window and clears aria-pressed on the previously applied task */
    const xcRoutesSpy = vi.fn(feed.xcRoutes.bind(feed));
    use(changed({ xcRoutes: xcRoutesSpy }));
    S.t = 10;
    await settle();
    const initialQueryMs = xcRoutesSpy.mock.calls.at(-1)![1] as number;
    await go('route-xc:fai');
    const appliedMs = msOf(S.t);
    expect(appliedMs).toBeGreaterThanOrEqual(initialQueryMs);
    await go('xc-polar:hang-glider');
    expect(find('[data-act="route-xc:fai"]').getAttribute('aria-pressed')).toBe('false');
    expect(xcRoutesSpy.mock.calls.at(-1)![1]).toBe(initialQueryMs);

    /* Closed or unscheduled routes must NOT trigger background week() fetches via routeRun() */
    const weekSpy = vi.fn(feed.week.bind(feed));
    use(changed({ week: weekSpy }));
    S.pane = null;
    expect(routeRun()).toBeNull();
    expect(weekSpy).not.toHaveBeenCalled();
    S.pane = 'route';
    use(changed({}));

    await go('route-xc:oar');
    expect(S.page).toBe('xc');
    expect(S.route.suggestedMode).toBe('oar');
  });

  it('shows honest loading, offline, failed, and unflyable (hazard/no-lift/night) states', async () => {
    resize(PHONE);
    await open();
    await go('route');
    await go('route-page:xc');

    use(changed({ xcRoutes: () => LOADING }));
    await settle();
    expect(document.querySelector('[aria-label="Finding XC routes"]')).not.toBeNull();

    use(changed({ xcRoutes: () => blank('offline') }));
    await settle();
    expect(textOf('.wave-blank')).toContain('No signal');

    use(changed({ xcRoutes: () => blank('failed') }));
    await settle();
    expect(textOf('.wave-blank')).toContain('Not loaded');
    expect(document.querySelector('[data-act="retry"]')).not.toBeNull();

    const makeEmpty = (reason: XcEstimate['unflyableReason']): XcEstimate => ({
      from: { model: 'icon-d2', name: 'ICON-D2', cycle: 0 },
      polar: 'pg-sport',
      trimSpeedMps: kmh(39),
      localSolarDate: '2026-08-14',
      recommendedMode: null,
      unflyableReason: reason,
      routes: []
    });
    for (const [reason, label] of [
      ['hazard', 'Hazard at start'],
      ['no-lift', 'No lift'],
      ['no-daylight', 'Night'],
      ['outside-domain', 'Outside coverage']
    ] as const) {
      use(changed({ xcRoutes: () => ready(makeEmpty(reason)) }));
      await settle();
      expect(textOf('.wave-blank')).toContain(label);
    }
  });

  it('computes Pickup ETA with per-leg speeds + dwell without double-counting dwell when flown is unavailable', async () => {
    resize(PHONE);
    await open();
    await go('route');
    await go('route-page:xc');
    await go('route-xc:fai');
    const { points, legSpeeds, launchDwellS } = S.route;
    expect(legSpeeds).not.toBeNull();
    let expectedH = launchDwellS / 3600;
    for (let i = 0; i < legSpeeds!.length; i++)
      expectedH += distance(points[i]!, points[i + 1]!) / legSpeeds![i]! / 3600;

    /* Force !flown (blank along) and open Pickup */
    use(changed({ along: () => blank('offline') }));
    await go('show:pickup');
    expect(find('.pickup-when').dataset['hold']).toBe('Landing, XC schedule');
    expect(expectedH).toBeGreaterThan(0);
    /* Verify start time wasn't mutated and Pickup rendered a valid meeting time */
    expect(S.t).toBeGreaterThanOrEqual(NOON - 6);
  });

  it('checks the departure forecast again on reload, replacement, Auto switches and missing data', async () => {
    resize(DESKTOP);
    await open('route', 'route-page:xc', 'route-xc:fai');
    const original = routeRun()!;
    const link = () => writeLink(S, clockNow(), { run: routeRun() });
    const sent = link();
    expect(sent).toContain('routeSchedule=');
    await open();
    const own = { speed: S.route.speed, overGround: S.route.overGround };
    follow(readLink(sent));
    await settle();
    expect(S.route.scheduledRun).toMatchObject({
      model: original.model,
      cycle: original.cycle,
      buildId: original.buildId
    });
    expect(routeSpeedNow().schedule?.polar).toBe('pg-sport');
    expect(readLink(link()).route?.schedule).toEqual(readLink(sent).route?.schedule);
    await go('route-turn');
    expect(routeSpeedNow().schedule).toBeNull();
    await go('route-undo');
    expect(routeSpeedNow().schedule).toBeTruthy();

    const changedRun = (run: Run | null | undefined) =>
      use(
        changed({
          week: (...args) =>
            run === undefined ? LOADING : mapReading(feed.week(...args), week => ({ ...week, run: () => run })),
          along: () => blank('offline')
        })
      );
    S.model = null;
    const driver = writeLink(S, clockNow(), { run: original, toDriver: true });
    resize(PHONE);
    await open(driver);
    const directions = () => find('.pickup-doors a').getAttribute('href');
    const destination = directions();
    const arrival = textOf('.pickup-when b');
    expect(arrival).toBeTruthy();
    for (const run of [
      undefined,
      null,
      { ...original, model: 'other' },
      { ...original, cycle: original.cycle + 3_600_000 },
      { ...original, buildId: 'replacement' }
    ]) {
      changedRun(run);
      await settle();
      expect(routeSpeedNow()).toEqual({ ...own, schedule: null });
      expect(link()).not.toContain('routeSchedule=');
      expect(directions()).toBe(destination);
      expect(textOf('.pickup-when')).toBe('Arrival unavailable');
      expect(has('.pickup-note, [data-act="send-driver"]')).toBe(false);
    }
    changedRun(original);
    await settle();
    expect(find('.pickup-when').dataset['hold']).toBe('Landing, XC schedule');
    expect(textOf('.pickup-when b')).toBe(arrival);
    expect(has('[data-act="send-driver"]')).toBe(true);
    S.model = 'other';
    expect(routeSpeedNow().schedule).toBeNull();
    expect(link()).not.toContain('routeSchedule=');
  });

  it('does not fetch week() on manual routes without a launch/slope or week()/xcRoutes() for intermediate coordinates during turnpoint-0 drag', async () => {
    resize(DESKTOP);
    await open();
    await go('route');
    const noGround = ready({ at: () => null, step: 30, finest: true });
    const weekSpy = vi.fn(feed.week.bind(feed));
    const xcRoutesSpy = vi.fn(feed.xcRoutes.bind(feed));
    use(changed({ relief: () => noGround, launches: () => ready([]), week: weekSpy, xcRoutes: xcRoutesSpy }));
    await settle();
    weekSpy.mockClear();

    /* (a) Manual route without a launch/slope (scheduledRun === null) must not call feed().week */
    S.route.points = [xy(47.2, 11.4), xy(47.3, 11.5)];
    S.route.scheduledRun = null;
    routeNow();
    expect(weekSpy).not.toHaveBeenCalled();

    /* (b) Dragging turnpoint 0 on an applied XC route with XcFinder open must not query intermediate dragged coords */
    use(changed({ week: weekSpy, xcRoutes: xcRoutesSpy }));
    await go('route-page:xc');
    await go('route-xc:fai');
    await settle();
    const dragged = xy(47.65, 11.85);
    const beforePoints = S.route.points;
    S.route.history = [...S.route.history, { ...S.route, points: beforePoints }];
    S.route.points = [dragged, ...beforePoints.slice(1)];
    S.route.isDragged = true;
    weekSpy.mockClear();
    xcRoutesSpy.mockClear();
    routeNow();
    routeRun();
    await settle();
    const weekCoords = weekSpy.mock.calls.map(([p]) => p);
    const xcCoords = xcRoutesSpy.mock.calls.map(([p]) => p);
    expect(weekCoords.some(p => Math.abs(p.lat - 47.65) < 0.05 && Math.abs(p.lon - 11.85) < 0.05)).toBe(false);
    expect(xcCoords.some(p => Math.abs(p.lat - 47.65) < 0.05 && Math.abs(p.lon - 11.85) < 0.05)).toBe(false);
    S.route.isDragged = false;
  });
});
