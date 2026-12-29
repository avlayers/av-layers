/** XC route finder in the Route pane: tasks, schedule/polar persistence, Pickup ETA, and drag isolation. */
import { describe, expect, it, vi } from 'vitest';
import { blank, LOADING, mapReading, ready, XC_POLARS_LIST, type XcEstimate } from '@av/feed';
import { fitView, toScreen, WHOLE_WORLD } from '@av/map';
import { between, boxOf, distance, latLon, lengthOf, passingAt, WORLD, xy } from '@av/pilot';
import { clockNow, msOf } from '../src/core/clock.ts';
import { routeRun } from '../src/core/forecast.ts';
import { readLink, writeLink } from '../src/core/link/index.ts';
import { activeSchedule, keptRoute } from '../src/core/routes.ts';
import { S } from '../src/core/state.ts';
import { XC_WING_OPTIONS } from '../src/core/xc-wings.ts';
import { follow } from '../src/places/follow.ts';
import { briefCall } from '../src/route/brief.ts';
import { landsAt, routeNow, routeSpeedNow, selectedPlace, speedName, speedNow } from '../src/route/flight.ts';
import { routeShot } from '../src/share/shot/route.ts';
import { writeBack } from '../src/shell/writeback.ts';
import { crossingFeed, mismatchRuns, UNFLYABLE_CASES, unflyableEstimate, withRun } from './xc-crossing.ts';
import * as app from './app.ts';

const { changed, DESKTOP, feed, find, go, has, NOON, open, pass, PHONE, resize, root, settle, textOf, textsOf, use } =
  app;
const applyRun = (...args: Parameters<typeof withRun>): void => use(withRun(...args));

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
    await open('route', 'route-page:xc');
    const wings = [...document.querySelectorAll('.xc-wing [data-act^="xc-polar:"]')];
    expect(wings.map(el => [el.getAttribute('data-act'), el.textContent?.trim()])).toEqual(
      XC_WING_OPTIONS.map(({ value, show }) => [`xc-polar:${value}`, show])
    );
    const wingState = [
      S.xc.polar,
      XC_WING_OPTIONS.map(o => o.value),
      XC_WING_OPTIONS.map(o => o.show),
      find('.xc-wing [data-act="xc-polar:pg-sport"]').getAttribute('aria-checked')
    ];
    expect(wingState).toEqual(['pg-sport', XC_POLARS_LIST, ['Club', 'Sport', 'Comp', 'HG'], 'true']);
    expect([document.querySelectorAll('.xc-task').length, textOf('.xc-task')]).toEqual([
      4,
      expect.stringContaining('FAI triangle')
    ]);

    await go(`tap:${xy(47.15, 11.35).join()}`);
    expect([S.page, S.route.points.length, S.route.selected]).toEqual(['xc', 1, null]);

    const ownBefore = { speed: S.route.speed, overGround: S.route.overGround };
    const tBefore = S.t;
    await go('route-xc:fai');
    await settle();
    const r = S.route;
    expect(r.points.length).toBeGreaterThanOrEqual(4);
    expect([r.own, r.overGround, r.legSpeeds?.length, r.suggestedMode, S.page]).toEqual([
      ownBefore,
      true,
      r.points.length - 1,
      'fai',
      null
    ]);
    expect(passingAt(routeNow()!, 0).t).toBeCloseTo(S.t, 3);
    expect([speedName(), writeLink(S, clockNow()).includes('routeSchedule=')]).toEqual(['Average ground speed', false]);

    const origRun = r.scheduledRun!;
    const activeLink = writeLink(S, clockNow(), { run: origRun });
    expect([activeLink.includes('routeSchedule='), /route(?:Legs|Dwell|Polar)=/.test(activeLink)]).toEqual([
      true,
      false
    ]);
    const parsed = readLink(activeLink);
    expect(parsed.route?.schedule).toMatchObject({ ...origRun, polar: 'pg-sport' });
    const staleLink = writeLink(S, clockNow(), { run: { ...origRun, cycle: origRun.cycle + 3_600_000 } });
    expect([staleLink.includes('routeSchedule='), staleLink.includes('routeMode=ground')]).toEqual([false, false]);
    expect(briefCall([xy(47.1, 11.2), xy(47.2, 11.4)]).verdict).toBeDefined();

    S.t += 2;
    await settle();
    const out = writeLink(S, clockNow());
    expect(activeSchedule(S.route, msOf(S.t), undefined, S.model)).toBeNull();
    expect(routeSpeedNow()).toEqual({ ...ownBefore, schedule: null });
    expect(speedNow()).toBeCloseTo(ownBefore.speed, 3);
    const afterShift = [speedName(), out.includes('routeMode=ground'), out.includes('routeSchedule=')];
    expect(afterShift).toEqual(['Average speed', false, false]);
    expect(routeShot()?.svg).toContain('Average speed ');

    follow(parsed);
    expect(S.route.scheduledPolar).toBe('pg-sport');
    await go('xc-polar:hang-glider', 'route-undo');
    const after = S.route;
    const afterUndo = [after.points.length, S.t, after.legSpeeds, after.suggestedMode, S.xc.polar];
    expect(afterUndo).toEqual([1, tBefore, null, null, 'hang-glider']);
  });

  it('detaches XC schedule on speed/ground edits, restores ownSpeed on geometry edits, and clears on route-clear', async () => {
    resize(DESKTOP);
    await open('route', 'route-page:xc');
    const ownBefore = { speed: S.route.speed, overGround: S.route.overGround };
    await go('route-xc:fai');
    expect(S.route.legSpeeds).not.toBeNull();
    await go('route-speed:1');
    expect([S.route.legSpeeds, S.route.suggestedMode]).toEqual([null, null]);

    await go('route-xc:fai', 'route-turn');
    const afterTurn = [S.route.legSpeeds, S.route.suggestedMode, S.route.overGround, S.route.own];
    expect(afterTurn).toEqual([null, null, ownBefore.overGround, null]);
    expect(S.route.speed).toBeCloseTo(ownBefore.speed, 3);

    await go('route-xc:oar');
    S.t += 2;
    await settle();
    await go('route-ground');
    expect([S.route.legSpeeds, S.route.overGround]).toEqual([null, true]);
    expect(S.route.speed).toBeCloseTo(ownBefore.speed, 3);

    await go('route-xc:open', 'route-clear');
    const c = S.route;
    expect([c.points.length, c.legSpeeds, c.suggestedMode, c.own]).toEqual([0, null, null, null]);
  });

  it('keeps XC page open on desktop, enables touch scrolling, and clears aria-pressed when switching wing class', async () => {
    resize(DESKTOP);
    await open('route', 'route-page:xc');
    expect(document.querySelector('[data-pane-page="route"] .rows[data-scroll]')).not.toBeNull();
    await go('route-xc:fai');
    expect([S.page, S.route.suggestedMode, find('[data-act="route-xc:fai"]').getAttribute('aria-pressed')]).toEqual([
      'xc',
      'fai',
      'true'
    ]);

    const xcSpy = vi.fn(feed.xcRoutes.bind(feed));
    use(changed({ xcRoutes: xcSpy }));
    S.t = 10;
    await settle();
    const initialQueryMs = xcSpy.mock.calls.at(-1)![1] as number;
    await go('route-xc:fai');
    expect(msOf(S.t)).toBeGreaterThanOrEqual(initialQueryMs);
    await go('xc-polar:hang-glider');
    expect([find('[data-act="route-xc:fai"]').getAttribute('aria-pressed'), xcSpy.mock.calls.at(-1)![1]]).toEqual([
      'false',
      initialQueryMs
    ]);

    const weekSpy = vi.fn(feed.week.bind(feed));
    use(changed({ week: weekSpy }));
    S.pane = null;
    expect([routeRun(), weekSpy.mock.calls.length]).toEqual([null, 0]);
    S.pane = 'route';
    use(changed({}));
    await go('route-xc:oar');
    expect([S.page, S.route.suggestedMode]).toEqual(['xc', 'oar']);
  });

  it('shows honest loading, offline, failed, and unflyable (hazard/no-lift/night) states', async () => {
    resize(PHONE);
    await open('route', 'route-page:xc');
    use(changed({ xcRoutes: () => LOADING }));
    await settle();
    expect(document.querySelector('[aria-label="Finding XC routes"]')).not.toBeNull();
    use(changed({ xcRoutes: () => blank('offline') }));
    await settle();
    expect(textOf('.wave-blank')).toContain('No signal');
    use(changed({ xcRoutes: () => blank('failed') }));
    await settle();
    expect([textOf('.wave-blank'), document.querySelector('[data-act="retry"]') !== null]).toEqual([
      expect.stringContaining('Not loaded'),
      true
    ]);
    for (const [reason, label] of UNFLYABLE_CASES) {
      use(changed({ xcRoutes: () => ready(unflyableEstimate(reason)) }));
      await settle();
      expect(textOf('.wave-blank')).toContain(label);
    }
  });

  it('retains XC schedule provenance across reload, edits, undo, and model/cycle/build mismatches', async () => {
    resize(DESKTOP);
    await open('route', 'route-page:xc', 'route-xc:fai');
    const orig = routeRun()!;
    const { model, cycle, buildId } = orig;
    const schedLand = landsAt(routeNow()!);
    const link = () => writeLink(S, clockNow(), { run: routeRun() });
    const hasSched = () => link().includes('routeSchedule=');
    const pressed = () => find('[data-act="route-xc:fai"]').getAttribute('aria-pressed');
    const sent = link();
    expect([sent.includes('routeSchedule='), /route(?:Legs|Dwell|Polar)=/.test(sent)]).toEqual([true, false]);

    /* Full write -> reset -> read -> follow -> write cycle on exact match */
    await open();
    const own = { speed: S.route.speed, overGround: S.route.overGround };
    follow(readLink(sent));
    await settle();
    expect(S.route.scheduledRun).toMatchObject({ model, cycle, buildId });
    expect(routeSpeedNow().schedule).toMatchObject({ model, cycle, buildId, polar: 'pg-sport' });
    expect(landsAt(routeNow()!)).toBeCloseTo(schedLand, 2);
    expect(readLink(link()).route?.schedule).toEqual(readLink(sent).route?.schedule);
    await go('route-page:xc');
    expect(pressed()).toBe('true');

    /* Time edit invalidates schedule & aria-pressed; restoring start time restores both */
    const startT = S.t;
    S.t = startT + 2;
    await settle();
    expect([routeSpeedNow(), pressed(), hasSched()]).toEqual([{ ...own, schedule: null }, 'false', false]);
    S.t = startT;
    await settle();
    expect([routeSpeedNow().schedule?.buildId, pressed(), hasSched()]).toEqual([buildId, 'true', true]);

    /* Geometry edit clears provenance & schedule; undo restores both */
    await go('route-turn');
    expect([S.route.scheduledRun, routeSpeedNow().schedule, pressed(), hasSched()]).toEqual([
      null,
      null,
      'false',
      false
    ]);
    await go('route-undo');
    expect([routeSpeedNow().schedule?.buildId, pressed(), hasSched()]).toEqual([buildId, 'true', true]);
    expect(landsAt(routeNow()!)).toBeCloseTo(schedLand, 2);

    /* Compare profile timing, applied-task state, and re-shared fields across all mismatch causes */
    applyRun({ ...orig, buildId: 'replacement' });
    await settle();
    const plainLand = landsAt(routeNow()!);
    expect(Math.abs(plainLand - schedLand)).toBeGreaterThan(0.05);

    S.model = null;
    for (const [label, run, hasAlong] of mismatchRuns(orig)) {
      applyRun(run);
      await settle();
      const out = link();
      const got = [routeSpeedNow(), out.includes('routeSchedule='), out.includes('routeMode=ground'), pressed()];
      expect(got, label).toEqual([{ ...own, schedule: null }, false, false, 'false']);
      if (hasAlong) expect(landsAt(routeNow()!), label).toBeCloseTo(plainLand, 2);
    }

    /* Explicit new model selection rejects icon-eu schedule and flies GFS at pilot own speed */
    use(feed);
    S.model = 'gfs';
    await settle();
    expect([routeSpeedNow(), hasSched(), pressed()]).toEqual([{ ...own, schedule: null }, false, 'false']);
    const gfsLand = landsAt(routeNow()!);
    expect(Math.abs(gfsLand - schedLand)).toBeGreaterThan(0.05);
    await go('route-turn', 'route-turn');
    expect(S.route.scheduledRun).toBeNull();
    expect(landsAt(routeNow()!)).toBeCloseTo(gfsLand, 2);
  });

  it('gates Pickup ETA on verified XC schedule and never rebinds malformed provenance', async () => {
    resize(DESKTOP);
    await open('route', 'route-page:xc', 'route-xc:fai');
    const orig = routeRun()!;
    const { points, legSpeeds, launchDwellS } = S.route;
    let expectedH = launchDwellS / 3600;
    for (let i = 0; i < legSpeeds!.length; i++)
      expectedH += distance(points[i]!, points[i + 1]!) / legSpeeds![i]! / 3600;
    const own = { speed: S.route.own!.speed, overGround: S.route.own!.overGround };
    const link = () => writeLink(S, clockNow(), { run: routeRun() });
    S.model = null;
    const sent = link();
    const driver = writeLink(S, clockNow(), { run: orig, toDriver: true });

    resize(PHONE);
    await open(driver);
    const hasSched = () => link().includes('routeSchedule=');
    const dir = () => find('.pickup-doors a').getAttribute('href');
    const hold = () => find('.pickup-when').dataset['hold'];
    const dest = dir();
    const eta = textOf('.pickup-when b');
    expect([Boolean(eta), expectedH > 0, S.t >= NOON - 6, hold()]).toEqual([true, true, true, 'Landing, XC schedule']);

    const when = () => textOf('.pickup-when');
    for (const [label, run] of mismatchRuns(orig)) {
      applyRun(run, true);
      await settle();
      const got = [routeSpeedNow(), hasSched(), dir(), when(), has('.pickup-note, [data-act="send-driver"]')];
      expect(got, label).toEqual([{ ...own, schedule: null }, false, dest, 'Arrival unavailable', false]);
    }
    applyRun(orig, true);
    await settle();
    const ok = [hold(), textOf('.pickup-when b'), has('[data-act="send-driver"]')];
    expect(ok).toEqual(['Landing, XC schedule', eta, true]);

    S.model = 'gfs';
    await settle();
    expect([routeSpeedNow().schedule, when(), hasSched()]).toEqual([null, 'Arrival unavailable', false]);

    use(feed);
    await open(sent.replace(orig.buildId!, ''));
    expect([S.route.scheduledRun, routeSpeedNow().schedule, hasSched()]).toEqual([null, null, false]);
    await go('show:pickup');
    expect(hold()).not.toBe('Landing, XC schedule');

    /* Length-mismatched or non-positive legSpeeds fall back to ground speed instead of stranding Pickup */
    for (const bad of [[8], [0, 8, 8], [-5, 8, 8]] as const) {
      const patch = (est: XcEstimate) => ({
        ...est,
        routes: est.routes.map(r => (r.mode === 'fai' ? { ...r, legSpeeds: bad } : r))
      });
      use(changed({ xcRoutes: (...args) => mapReading(feed.xcRoutes(...args), patch) }));
      await open('route', 'route-page:xc', 'route-xc:fai', 'show:pickup');
      expect([S.route.scheduledRun, S.route.legSpeeds, hold()]).toEqual([null, null, 'Landing, ground speed']);
    }
  });

  it('does not fetch week() on manual or legacy unscheduled routes without a launch/slope, and keeps drag origin frozen', async () => {
    resize(DESKTOP);
    await open('route');
    const noGround = ready({ at: () => null, step: 30, finest: true });
    const weekSpy = vi.fn(feed.week.bind(feed));
    const xcSpy = vi.fn(feed.xcRoutes.bind(feed));
    use(changed({ relief: () => noGround, launches: () => ready([]), week: weekSpy, xcRoutes: xcSpy }));
    await settle();
    const probe = () => {
      weekSpy.mockClear();
      xcSpy.mockClear();
      routeNow();
      routeRun();
      return [weekSpy.mock.calls.length, xcSpy.mock.calls.length];
    };
    S.route.points = [xy(47.2, 11.4), xy(47.3, 11.5)];
    S.route.scheduledRun = null;
    expect(probe()).toEqual([0, 0]);
    follow(readLink(`${writeLink(S, clockNow())}&routeMode=ground&routeLegs=22,28&routeDwell=600`));
    expect([S.route.scheduledRun, ...probe()]).toEqual([null, 0, 0]);

    use(changed({ week: weekSpy, xcRoutes: xcSpy }));
    await go('route-page:xc', 'route-xc:fai');
    await settle();
    const before = S.route.points;
    S.route.history = [...S.route.history, { ...S.route, points: before }];
    S.route.points = [xy(47.65, 11.85), ...before.slice(1)];
    S.route.isDragged = true;
    probe();
    await settle();
    const near = (calls: readonly (readonly unknown[])[]) =>
      calls.some(([p]) => Math.hypot((p as { lat: number }).lat - 47.65, (p as { lon: number }).lon - 11.85) < 0.05);
    expect([near(weekSpy.mock.calls), near(xcSpy.mock.calls)]).toEqual([false, false]);
    S.route.isDragged = false;
  });

  it('preserves pending provenance past the 260 ms writeback delay on cold load, then writes back only verified schedules', async () => {
    writeBack(root, null);
    resize(DESKTOP);
    await open('route', 'route-page:xc', 'route-xc:fai');
    const orig = routeRun()!;
    const schedLand = landsAt(routeNow()!);
    const sent = writeLink(S, clockNow(), { run: orig });
    const urlHas = (part: string) => location.search.includes(part);
    const coldLoad = async () => {
      await open();
      const own = { speed: S.route.speed, overGround: S.route.overGround };
      history.replaceState(null, '', sent);
      use(changed({ week: () => LOADING }));
      follow(readLink(sent));
      await settle();
      await go('route-page:legs');
      await pass(400);
      const pending = [location.search, S.route.scheduledRun?.buildId, routeSpeedNow()];
      expect(pending).toEqual([sent, orig.buildId, { ...own, schedule: null }]);
      return own;
    };
    try {
      await coldLoad();
      use(feed);
      await settle();
      await pass(300);
      expect([routeSpeedNow().schedule?.buildId, urlHas('routeSchedule=')]).toEqual([orig.buildId, true]);
      expect(landsAt(routeNow()!)).toBeCloseTo(schedLand, 2);

      const own = await coldLoad();
      applyRun({ ...orig, buildId: 'replacement' });
      await settle();
      await pass(300);
      const after = [routeSpeedNow(), urlHas('routeSchedule='), urlHas('routeMode=ground')];
      expect(after).toEqual([{ ...own, schedule: null }, false, false]);
    } finally {
      use(feed);
      history.replaceState(null, '', '/');
    }
  });

  it('applies, edits, undoes, saves, reopens, and inspects a date-line-crossing XC task', async () => {
    resize(DESKTOP);
    await open('route', 'route-page:xc');
    use(crossingFeed(msOf(NOON)));
    await settle();
    await go('route-xc:oar');
    await settle();

    const pts = S.route.points;
    const [x0, , x1] = boxOf(pts);
    const mid = latLon(between(pts[0]!, pts[1]!, 0.5));
    const view = fitView(pts, { ...DESKTOP, below: 0 }, WHOLE_WORLD);
    const durationH = landsAt(routeNow()!) - S.t;
    expect([
      pts.length,
      lengthOf(pts) > 17_500 && lengthOf(pts) < 19_000,
      x1 - x0 < 300,
      Math.abs(mid.lon) > 179.95,
      view.k > 1,
      pts.every(p => {
        const [px] = toScreen(view, { ...DESKTOP, below: 0 }, ...p);
        return px > 20 && px < DESKTOP.w - 20;
      }),
      durationH > 0.5 && durationH < 2
    ]).toEqual([3, true, true, true, true, true, true]);

    /* Edit (bend + reverse) and undo back to the crossing task */
    await go('route-bend:0');
    expect([S.route.points.length, Math.abs(latLon(S.route.points[1]!).lon) > 179.95]).toEqual([4, true]);
    await go('route-turn');
    expect([S.route.points[0]![0] >= 0 && S.route.points[0]![0] < WORLD, lengthOf(S.route.points) < 19_000]).toEqual([
      true,
      true
    ]);
    await go('route-undo', 'route-undo');
    expect(S.route.points).toEqual(pts);

    /* Save, clear, reopen from Saved, round-trip link, and inspect turnpoint + briefCall */
    await go('route-keep');
    const saved = keptRoute(pts)!;
    await go('route-clear', `route-load:${saved.id}`);
    const parsed = readLink(writeLink(S, clockNow(), { run: routeRun() }));
    await go('route-pick:1');
    expect([
      S.route.points,
      parsed.route?.points.length,
      parsed.route!.points.every(p => latLon(p).lon >= -180 && latLon(p).lon < 180),
      briefCall(S.route.points).verdict !== undefined
    ]).toEqual([pts, 3, true, true]);
    expect(latLon(selectedPlace()!.at).lon).toBeCloseTo(-179.9, 5);
  });
});
