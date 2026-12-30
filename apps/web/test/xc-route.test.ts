/** XC route finder in the Route pane: tasks, schedule/polar persistence, Pickup ETA, and drag isolation. */
import { describe, expect, it, vi } from 'vitest';
import { blank, LOADING, mapReading, ready, XC_POLARS_LIST } from '@av/feed';
import { fitView, toScreen, WHOLE_WORLD } from '@av/map';
import { bareSpot, between, boxOf, distance, latLon, lengthOf, passingAt, WORLD, xy } from '@av/pilot';
import { barsName, forecastPlace, representative } from '../src/core/bars.ts';
import { clockNow, msOf } from '../src/core/clock.ts';
import { routeRun } from '../src/core/forecast.ts';
import { readLink, writeLink } from '../src/core/link/index.ts';
import { activeSchedule, keptRoute } from '../src/core/routes.ts';
import { S } from '../src/core/state.ts';
import { XC_WING_OPTIONS } from '../src/core/xc-wings.ts';
import { follow } from '../src/places/follow.ts';
import { briefCall } from '../src/route/brief.ts';
import { inViewRoute } from '../src/route/commands.ts';
import { landsAt, routeNow, routeSpeedNow, selectedPlace, speedName, speedNow } from '../src/route/flight.ts';
import { routeShot } from '../src/share/shot/route.ts';
import { writeBack } from '../src/shell/writeback.ts';
import { crossingFeed, mismatchRuns, UNFLYABLE_CASES, unflyableEstimate, withRun } from './xc-crossing.ts';
import * as app from './app.ts';

const { changed, DESKTOP, feed, find, go, has, NOON, open, pass, PHONE, resize, root, settle, textOf, textsOf, use } =
  app;
const runTo = async (...args: Parameters<typeof withRun>) => {
  use(withRun(...args));
  await settle();
};
const putFeed = async (doors: Parameters<typeof changed>[0]) => {
  use(changed(doors));
  await settle();
};
const panTo = async ([x, y]: readonly [number, number], k = 2) => {
  Object.assign(S.map, { x, y, k });
  await settle();
};
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b);

describe('XC route finder in Route pane', () => {
  it('renders NoLine with Freehand + Tabs (XC & Saved) cleanly at 320 px with S.words = true', async () => {
    resize({ w: 320, h: 568 });
    await open();
    S.words = true;
    await go('route');
    eq([textsOf('.page-names [role=tab]'), app.nameOf('[data-act="route-page:xc"]')], [['XC', 'Saved'], 'XC tasks']);
    expect(app.nameOf('[data-act="route-page:saved"]')).toBe('Saved routes');
    expect(document.querySelectorAll('.pane-head button').length).toBeLessThanOrEqual(3);
  });

  it('keeps the origin and selected date when Day redraws from a noon anchor', async () => {
    const read = vi.fn(feed.xcRoutes.bind(feed));
    use(changed({ xcRoutes: read }));
    await open('route', 'route-page:xc', 'xc-start:hour', 'day:1');
    const [place] = read.mock.calls.at(-1)!;
    const t = S.t;
    const clock = feed.clock(place);
    const date = clockNow().date(1);
    read.mockClear();
    await go('xc-start:day');
    await settle();
    expect(read.mock.calls.length).toBeGreaterThan(1);
    for (const [origin, ms, , , mode] of read.mock.calls)
      eq([origin, ms, mode], [place, clock.ms(clock.day(date) * 24 + 12), 'day']);
    eq([S.t, clockNow().date(Math.floor(S.t / 24))], [t, date]);
  });

  it('finds XC tasks, lets tapping the map change origin without closing XC, applies task with undo, and falls back to air mode when time shifts', async () => {
    resize(PHONE);
    await open('route', 'route-page:xc');
    const polarEls = [...document.querySelectorAll('.xc-wing [data-act^="xc-polar:"]')];
    const gotWings = polarEls.map(e => [e.getAttribute('data-act'), e.textContent?.trim()]);
    eq(
      gotWings,
      XC_WING_OPTIONS.map(o => [`xc-polar:${o.value}`, o.show])
    );
    const expWings = XC_POLARS_LIST.map((v, i) => [v, ['Club', 'Sport', 'Comp', 'HG'][i]]);
    eq([S.xc.polar, XC_WING_OPTIONS.map(o => [o.value, o.show])], ['pg-sport', expWings]);
    expect(find('.xc-wing [data-act="xc-polar:pg-sport"]').getAttribute('aria-checked')).toBe('true');
    eq([document.querySelectorAll('.xc-task').length, textOf('.xc-task')?.includes('FAI triangle')], [4, true]);

    await go(`tap:${xy(47.15, 11.35).join()}`);
    eq([S.page, S.route.points.length, S.route.selected], ['xc', 1, null]);

    const own0 = { speed: S.route.speed, overGround: S.route.overGround };
    const t0 = S.t;
    await go('route-xc:fai');
    const r = S.route;
    eq([r.points.length >= 4, r.own, r.overGround, S.page], [true, own0, true, null]);
    eq([r.legSpeeds?.length, r.suggestedMode], [r.points.length - 1, 'fai']);
    expect(passingAt(routeNow()!, 0).t).toBeCloseTo(S.t, 3);
    eq([speedName(), writeLink(S, clockNow()).includes('routeSchedule=')], ['Average ground speed', false]);

    const origRun = r.scheduledRun!;
    const activeLink = writeLink(S, clockNow(), { run: origRun });
    const parsed = readLink(activeLink);
    const stale = writeLink(S, clockNow(), { run: { ...origRun, cycle: origRun.cycle + 3_600_000 } });
    eq([activeLink.includes('routeSchedule='), /route(?:Legs|Dwell|Polar)=/.test(activeLink)], [true, false]);
    eq([stale.includes('routeSchedule='), stale.includes('routeMode=ground')], [false, false]);
    expect(parsed.route?.schedule).toMatchObject({ ...origRun, polar: 'pg-sport' });
    expect(briefCall([xy(47.1, 11.2), xy(47.2, 11.4)]).verdict).toBeDefined();

    S.t += 2;
    await settle();
    const out = writeLink(S, clockNow());
    eq([activeSchedule(S.route, msOf(S.t), undefined, S.model), routeSpeedNow()], [null, { ...own0, schedule: null }]);
    expect(speedNow()).toBeCloseTo(own0.speed, 3);
    eq([speedName(), /routeMode=ground|routeSchedule=/.test(out)], ['Average speed', false]);
    expect(routeShot()?.svg).toContain('Average speed ');

    follow(parsed);
    expect(S.route.scheduledPolar).toBe('pg-sport');
    await go('xc-polar:hang-glider', 'route-undo');
    eq([S.route.points.length, S.t, S.route.legSpeeds, S.xc.polar], [1, t0, null, 'hang-glider']);
  });

  it('detaches XC schedule on speed/ground edits, restores ownSpeed on geometry edits, and clears on route-clear', async () => {
    resize(DESKTOP);
    await open('route', 'route-page:xc', 'route-xc:fai');
    const own0 = S.route.own!;
    expect(S.route.legSpeeds).not.toBeNull();
    await go('route-speed:1');
    eq([S.route.legSpeeds, S.route.suggestedMode], [null, null]);

    await go('route-xc:fai', 'route-turn');
    eq([S.route.legSpeeds, S.route.suggestedMode, S.route.own], [null, null, null]);
    eq([S.route.overGround, Math.abs(S.route.speed - own0.speed) < 0.01], [own0.overGround, true]);

    await go('route-xc:oar');
    S.t += 2;
    await settle();
    await go('route-ground');
    eq([S.route.legSpeeds, S.route.overGround, Math.abs(S.route.speed - own0.speed) < 0.01], [null, true, true]);

    await go('route-xc:open', 'route-clear');
    eq([S.route.points.length, S.route.legSpeeds, S.route.suggestedMode, S.route.own], [0, null, null, null]);
  });

  it('keeps XC page open on desktop, enables touch scrolling, and clears aria-pressed when switching wing class', async () => {
    resize(DESKTOP);
    await open('route', 'route-page:xc', 'route-xc:fai');
    const faiBtn = () => find('[data-act="route-xc:fai"]').getAttribute('aria-pressed');
    eq([has('.rows[data-scroll]'), S.page, S.route.suggestedMode, faiBtn()], [true, 'xc', 'fai', 'true']);

    const xcSpy = vi.fn(feed.xcRoutes.bind(feed));
    use(changed({ xcRoutes: xcSpy }));
    S.t = 10;
    await settle();
    const q0 = xcSpy.mock.calls.at(-1)![1] as number;
    await go('route-xc:fai');
    expect(msOf(S.t)).toBeGreaterThanOrEqual(q0);
    await go('xc-polar:hang-glider');
    eq([faiBtn(), xcSpy.mock.calls.at(-1)![1]], ['false', q0]);

    const weekSpy = vi.fn(feed.week.bind(feed));
    use(changed({ week: weekSpy }));
    S.pane = null;
    eq([routeRun(), weekSpy.mock.calls.length], [null, 0]);
    S.pane = 'route';
    use(changed({}));
    await go('route-xc:oar');
    eq([S.page, S.route.suggestedMode], ['xc', 'oar']);
  });

  it('shows honest loading, offline, failed, and unflyable (hazard/no-lift/night) states', async () => {
    resize(PHONE);
    await open('route', 'route-page:xc');
    await putFeed({ xcRoutes: () => LOADING });
    expect(has('[aria-label="Finding XC routes"]')).toBe(true);
    await putFeed({ xcRoutes: () => blank('offline') });
    expect(textOf('.wave-blank')).toContain('No signal');
    await putFeed({ xcRoutes: () => blank('failed') });
    eq([textOf('.wave-blank')?.includes('Not loaded'), has('[data-act="retry"]')], [true, true]);
    for (const [reason, label] of UNFLYABLE_CASES) {
      await putFeed({ xcRoutes: () => ready(unflyableEstimate(reason)) });
      expect(textOf('.wave-blank')).toContain(label);
    }
  });

  it('retains XC schedule provenance across reload, edits, undo, and model/cycle/build mismatches', async () => {
    resize(DESKTOP);
    await open('route', 'route-page:xc', 'route-xc:fai');
    const orig = routeRun()!;
    const schedLand = landsAt(routeNow()!);
    const link = () => writeLink(S, clockNow(), { run: routeRun() });
    const hasSched = () => link().includes('routeSchedule=');
    const pressed = () => find('[data-act="route-xc:fai"]').getAttribute('aria-pressed');
    const sent = link();
    eq([sent.includes('routeSchedule='), /route(?:Legs|Dwell|Polar)=/.test(sent)], [true, false]);

    await open();
    const own = { speed: S.route.speed, overGround: S.route.overGround };
    follow(readLink(sent));
    await go('route-page:xc');
    expect(S.route.scheduledRun).toEqual({ model: orig.model, cycle: orig.cycle, buildId: orig.buildId });
    expect(routeSpeedNow().schedule).toMatchObject({ ...S.route.scheduledRun, polar: 'pg-sport' });
    expect(landsAt(routeNow()!)).toBeCloseTo(schedLand, 2);
    eq([readLink(link()).route?.schedule, pressed()], [readLink(sent).route?.schedule, 'true']);

    const startT = S.t;
    S.t = startT + 2;
    await settle();
    eq([routeSpeedNow(), pressed(), hasSched()], [{ ...own, schedule: null }, 'false', false]);
    S.t = startT;
    await settle();
    eq([routeSpeedNow().schedule?.buildId, pressed(), hasSched()], [orig.buildId, 'true', true]);

    await go('route-turn');
    eq([S.route.scheduledRun, routeSpeedNow().schedule, pressed(), hasSched()], [null, null, 'false', false]);
    await go('route-undo');
    eq([routeSpeedNow().schedule?.buildId, pressed(), hasSched()], [orig.buildId, 'true', true]);
    expect(landsAt(routeNow()!)).toBeCloseTo(schedLand, 2);

    await runTo({ ...orig, buildId: 'replacement' });
    const plainLand = landsAt(routeNow()!);
    expect(Math.abs(plainLand - schedLand)).toBeGreaterThan(0.02);

    S.model = null;
    for (const [label, run, hasAlong] of mismatchRuns(orig)) {
      await runTo(run);
      const got = [routeSpeedNow(), /routeSchedule=|routeMode=ground/.test(link()), pressed()];
      expect(got, label).toEqual([{ ...own, schedule: null }, false, 'false']);
      if (hasAlong) expect(landsAt(routeNow()!), label).toBeCloseTo(plainLand, 2);
    }

    use(feed);
    S.model = 'gfs';
    await settle();
    const gfsLand = landsAt(routeNow()!);
    eq([!routeSpeedNow().schedule, hasSched(), pressed(), gfsLand !== schedLand], [true, false, 'false', true]);
    await go('route-turn', 'route-turn');
    eq([S.route.scheduledRun, Math.abs(landsAt(routeNow()!) - gfsLand) < 0.01], [null, true]);
  });

  it('gates Pickup ETA on verified XC schedule and never rebinds malformed provenance', async () => {
    resize(DESKTOP);
    await open('route', 'route-page:xc', 'route-xc:fai');
    const orig = routeRun()!;
    const { points, legSpeeds, launchDwellS } = S.route;
    const expH = legSpeeds!.reduce((s, v, i) => s + distance(points[i]!, points[i + 1]!) / v, launchDwellS) / 3600;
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
    const when = () => textOf('.pickup-when');
    const dest = dir();
    const eta = textOf('.pickup-when b');
    eq([Boolean(eta), expH > 0, S.t >= NOON - 6, hold()], [true, true, true, 'Landing, XC schedule']);

    for (const [label, run] of mismatchRuns(orig)) {
      await runTo(run, true);
      const got = [routeSpeedNow(), hasSched(), dir(), when(), has('.pickup-note, [data-act="send-driver"]')];
      expect(got, label).toEqual([{ ...own, schedule: null }, false, dest, 'Arrival unavailable', false]);
    }
    await runTo(orig, true);
    eq([hold(), textOf('.pickup-when b'), has('[data-act="send-driver"]')], ['Landing, XC schedule', eta, true]);

    S.model = 'gfs';
    await settle();
    eq([routeSpeedNow().schedule, when(), hasSched()], [null, 'Arrival unavailable', false]);

    use(feed);
    await open(sent.replace(orig.buildId!, ''), 'show:pickup');
    eq([S.route.scheduledRun, routeSpeedNow().schedule, hasSched()], [null, null, false]);
    expect(hold()).not.toBe('Landing, XC schedule');

    for (const bad of [[8], [0, 8, 8], [-5, 8, 8]] as const) {
      const fn = <T extends { readonly mode: string }>(r: T): T => (r.mode === 'fai' ? { ...r, legSpeeds: bad } : r);
      use(changed({ xcRoutes: (...a) => mapReading(feed.xcRoutes(...a), e => ({ ...e, routes: e.routes.map(fn) })) }));
      await open('route', 'route-page:xc', 'route-xc:fai', 'show:pickup');
      eq([S.route.scheduledRun, S.route.legSpeeds, hold()], [null, null, 'Landing, ground speed']);
    }
  });

  it('does not fetch week() on manual or legacy unscheduled routes without a launch/slope, and keeps drag origin frozen', async () => {
    resize(DESKTOP);
    await open('route');
    const weekSpy = vi.fn(feed.week.bind(feed));
    const xcSpy = vi.fn(feed.xcRoutes.bind(feed));
    const noGround = ready({ at: () => null, step: 30, finest: true });
    use(changed({ relief: () => noGround, launches: () => ready([]), week: weekSpy, xcRoutes: xcSpy }));
    await settle();
    const probe = () => {
      vi.clearAllMocks();
      return [routeNow(), routeRun(), weekSpy.mock.calls.length, xcSpy.mock.calls.length].slice(2);
    };
    Object.assign(S.route, { points: [xy(47.2, 11.4), xy(47.3, 11.5)], scheduledRun: null });
    eq(probe(), [0, 0]);
    follow(readLink(`${writeLink(S, clockNow())}&routeMode=ground&routeLegs=22,28&routeDwell=600`));
    eq([S.route.scheduledRun, ...probe()], [null, 0, 0]);

    use(changed({ week: weekSpy, xcRoutes: xcSpy }));
    await go('route-page:xc', 'route-xc:fai');
    const prev = S.route.points;
    S.route.history = [...S.route.history, { ...S.route, points: prev }];
    Object.assign(S.route, { points: [xy(47.65, 11.85), ...prev.slice(1)], isDragged: true });
    probe();
    await settle();
    const near = (cs: readonly (readonly unknown[])[]) =>
      cs.some(([p]) => Math.abs((p as { lat: number }).lat - 47.65) < 0.05);
    eq([near(weekSpy.mock.calls), near(xcSpy.mock.calls)], [false, false]);
    S.route.isDragged = false;
  });

  it('preserves pending provenance past the 260 ms writeback delay on cold load, then writes back only verified schedules', async () => {
    writeBack(root, null);
    resize(DESKTOP);
    await open('route', 'route-page:xc', 'route-xc:fai');
    const orig = routeRun()!;
    const schedLand = landsAt(routeNow()!);
    const sent = writeLink(S, clockNow(), { run: orig });
    const coldLoad = async () => {
      await open();
      const own = { speed: S.route.speed, overGround: S.route.overGround };
      history.replaceState(null, '', sent);
      use(changed({ week: () => LOADING }));
      follow(readLink(sent));
      await go('route-page:legs');
      await pass(400);
      eq([location.search, S.route.scheduledRun?.buildId], [sent, orig.buildId]);
      eq(routeSpeedNow(), { ...own, schedule: null });
      return own;
    };
    try {
      await coldLoad();
      use(feed);
      await settle();
      await pass(300);
      eq([location.search.includes('routeSchedule='), Math.abs(landsAt(routeNow()!) - schedLand) < 0.01], [true, true]);

      const own = await coldLoad();
      await runTo({ ...orig, buildId: 'replacement' });
      await pass(300);
      const leaked = /routeSchedule=|routeMode=ground/.test(location.search);
      eq([routeSpeedNow(), leaked], [{ ...own, schedule: null }, false]);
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

    const pts = S.route.points;
    const [x0, , x1] = boxOf(pts);
    const mid = latLon(between(pts[0]!, pts[1]!, 0.5));
    const box = { ...DESKTOP, below: 0 };
    const view = fitView(pts, box, WHOLE_WORLD);
    const dur = landsAt(routeNow()!) - S.t;
    const inBox = pts.every(p => toScreen(view, box, ...p)[0] > 20 && toScreen(view, box, ...p)[0] < DESKTOP.w - 20);
    eq([pts.length, x1 - x0 < 300, Math.abs(mid.lon) > 179.95, view.k > 1, inBox], [3, true, true, true, true]);
    eq([lengthOf(pts) > 17_500 && lengthOf(pts) < 19_000, dur > 0.5 && dur < 2], [true, true]);

    await go('route-bend:0');
    eq([S.route.points.length, Math.abs(latLon(S.route.points[1]!).lon) > 179.95], [4, true]);
    await go('route-turn');
    eq([S.route.points[0]![0] >= 0 && S.route.points[0]![0] < WORLD, lengthOf(S.route.points) < 19_000], [true, true]);
    await go('route-undo', 'route-undo');
    eq(S.route.points, pts);

    await go('route-keep');
    await go('route-clear', `route-load:${keptRoute(pts)!.id}`);
    const parsed = readLink(writeLink(S, clockNow(), { run: routeRun() }));
    await go('route-pick:1');
    const validLons = parsed.route!.points.every(p => latLon(p).lon >= -180 && latLon(p).lon < 180);
    eq([S.route.points, parsed.route?.points.length, validLons, !!briefCall(pts).verdict], [pts, 3, true, true]);
    expect(latLon(selectedPlace()!.at).lon).toBeCloseTo(-179.9, 5);
  });

  it('resets off-screen routes in place (incl. antipodal & 320x568 hidesMap), keeps zoomed mid-leg, and hands Timebar to panned view', async () => {
    resize({ w: 320, h: 568 });
    const nw = [xy(47.39, 11.18), xy(47.41, 11.22)] as const;
    const se = xy(47.16, 11.86);
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ height: 500 } as DOMRect);
    await open('route', 'route-page:saved');
    await panTo(se, 8);
    await go(app.setLine(...nw));
    eq([inViewRoute(), Math.hypot(S.map.x - se[0], S.map.y - se[1]) < 1], [true, true]);
    rect.mockRestore();
    await go('route-page:saved');
    eq([inViewRoute(), Math.hypot(S.map.x - se[0], S.map.y - se[1]) > 400], [true, true]);

    const wide = [xy(47.2, 11.2), xy(47.38, 11.8)] as const;
    await open(app.setLine(...wide));
    S.extent = null;
    await panTo(between(wide[0], wide[1], 0.5), 8);
    S.route.points = [xy(47.2, -168.5), xy(47.3, -168.4)];
    eq([inViewRoute(), (S.route.points = wide) && inViewRoute()], [false, true]);

    await open(app.setLine(...nw), 'close');
    await panTo(se, 8);
    eq([inViewRoute(), Math.abs((forecastPlace()?.lat ?? 0) - 47.16) < 0.08], [false, true]);
    await go('route');
    eq([S.route.points, distance([S.map.x, S.map.y], se) < 5, app.said.at(-1)?.undo], [[], true, 'route-undo']);
    await go('route-undo');
    eq([S.route.points.length, inViewRoute()], [2, true]);

    resize(DESKTOP);
    await open('route', 'route-page:xc', 'route-xc:fai');
    await panTo(se, 8);
    eq([inViewRoute(), barsName() !== 'Start'], [false, true]);
    Object.assign(S, { page: null });
    await go('route-page:xc');
    eq([S.route.points.length, S.page, app.said.length], [0, 'xc', 0]);
  });

  it('snaps interactive xc-start within 180 px, enriches isOnlyNamed via DEM at spot.at, holds mid-fling without fetches, and replaces start on tap', async () => {
    resize(PHONE);
    await open('route', 'route-page:xc');
    const spot = representative()!;
    const markAct = find('[data-id="xc-start"]').getAttribute('data-mark');
    const expStart = [spot.name, `${spot.name}, start`, `tap:${spot.at.join()}`];
    eq([textOf('.head h1'), app.nameOf('[data-id="xc-start"]'), markAct], expStart);
    expect(app.namesOf('.xc-task').every(n => n?.endsWith(`, ${spot.name}`))).toBe(true);

    const xcSpy = vi.fn(feed.xcRoutes.bind(feed));
    const relSpy = vi.fn(feed.relief.bind(feed));
    use(changed({ xcRoutes: xcSpy, relief: relSpy }));
    const stage = (await import('../src/map/MapView.tsx')).mapStage()!;
    const far = xy(47.16, 11.86);
    Object.defineProperty(stage, 'busy', { configurable: true, value: true });
    try {
      stage.redraw();
      await panTo([S.map.x + 5, S.map.y], S.map.k);
      eq([relSpy.mock.calls.length, xcSpy.mock.calls.every(([o]) => o.lat === spot.lat)], [0, true]);
      vi.clearAllMocks();
      await panTo(far, 8);
      eq([has('[aria-label="Finding XC routes"]'), xcSpy.mock.calls.length, relSpy.mock.calls.length], [true, 0, 0]);
    } finally {
      Reflect.deleteProperty(stage, 'busy');
      stage.redraw();
    }

    const s = bareSpot({ id: 'mj', name: 'Mt John', area: '', kind: 'launch', lat: 47.161, lon: 11.861 });
    const at = (x: number, y: number) => (distance([x, y], s.at) < 5 ? 1025 : 300);
    await putFeed({ launches: () => ready([s]), relief: () => ready({ at, step: 30, finest: true }), xcRoutes: xcSpy });
    expect(xcSpy.mock.calls.at(-1)?.[0]).toMatchObject({ name: 'Mt John', alt: 1025 });
    expect(textOf('.head h1')).toBe('Mt John');

    use(feed);
    await open('route', app.setLine(xy(47.26, 11.38), xy(47.31, 11.45)), 'route-pick:1');
    expect(textOf('.head small')).toMatch(/\d+:\d+–\d+:\d+.*, /);
    Object.assign(S, { page: 'xc' });
    await go(`tap:${xy(47.28, 11.4).join()}`);
    eq([S.page, S.route.points.length, S.route.selected, app.said.at(-1)?.words], ['xc', 1, null, 'Route replaced']);
    expect(app.namesOf('.xc-task').some(n => n?.endsWith(`, ${textOf('.head h1')}`))).toBe(false);
    Object.assign(S, { page: null });
    await panTo(far, 8);
    await go(`tap:${far.join()}`);
    eq([S.route.points.length, distance(S.route.points[0]!, far) < 50], [1, true]);
  });
});
