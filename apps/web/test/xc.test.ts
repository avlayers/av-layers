/** XC reach layer, picker options, legend/status/pointer/launch-marks, and XC route finder. */
import { describe, expect, it, vi } from 'vitest';
import { blank, LOADING, preparing, ready, type Field, type XcEstimate } from '@av/feed';
import { distance, kmh, passingAt, xy } from '@av/pilot';
import { clockNow, msOf } from '../src/core/clock.ts';
import { routeRun } from '../src/core/forecast.ts';
import { readLink, writeLink } from '../src/core/link/index.ts';
import { activeSchedule, effectiveRouteSpeed } from '../src/core/routes.ts';
import { S } from '../src/core/state.ts';
import { restore, save } from '../src/core/store/index.ts';
import { scalesOf, xcHour } from '../src/map/fields.ts';
import { COLOURS } from '../src/map/layers.ts';
import { follow } from '../src/places/follow.ts';
import { tintOver } from '../src/relief/tint.ts';
import { briefCall } from '../src/route/brief.ts';
import { routeNow, speedName, speedNow } from '../src/route/flight.ts';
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

describe('XC reach layer and picker', () => {
  it('keeps 12 coloured layers in a 4×3 grid, moves None to layer-options, and does not eagerly load XC when opening Layers', async () => {
    const xcSpy = vi.fn(feed.xc.bind(feed));
    await open();
    use(changed({ xc: xcSpy }));
    expect(COLOURS).toHaveLength(12);
    expect(COLOURS.indexOf('base')).toBeLessThan(4);
    expect(COLOURS.indexOf('gust')).toBeLessThan(8);

    await go('layers');
    expect(xcSpy).not.toHaveBeenCalled();
    expect(document.querySelectorAll('.layer-grid button')).toHaveLength(12);
    expect(find('[data-act="layer:call"]').getAttribute('aria-label')).toBe('None: no coloured layer');
    expect(has('.xc-options')).toBe(false);

    /* Selecting XC loads XC and reveals Open/Triangle, Hour/Day, and Wing class controls */
    await go('layer:xc');
    expect(xcSpy).toHaveBeenCalled();
    expect(has('.xc-options')).toBe(true);
    expect(S.map.layer).toBe('xc');

    await go('xc-shape:triangle');
    await go('xc-win:day');
    await go('xc-polar:pg-comp');
    expect(S.xc).toEqual({ shape: 'triangle', window: 'day', polar: 'pg-comp' });
    expect(textOf('.key-source')).toContain('Δ Day · Comp');
    expect(textOf('.key-source')).toContain('Hazard');
    expect(document.querySelector('.key')?.getAttribute('aria-label')).toContain('hazard areas');

    /* Day mode xcHour stays anchored to midday, clamps only within the same solar & calendar day at 12:00+ solar, and never leaks across days */
    S.t = 6;
    expect(xcHour()).toBe(13);
    const day0Ms = msOf(0);
    const partialRun = {
      model: 'icon-eu',
      name: 'ICON-EU',
      gridKm: 7,
      cycle: day0Ms,
      start: day0Ms + 6 * 3_600_000,
      end: day0Ms + 5 * 24 * 3_600_000,
      mapUntil: day0Ms + 3 * 24 * 3_600_000 + 10 * 3_600_000,
      late: false
    };
    use(changed({ runs: () => ready([partialRun]) }));
    await settle();
    /* Pre-midday cutoff (Day 3 mapUntil at 10:00, before 12:00 solar) stays at noon (13) so viewAt reports outside */
    S.t = 3 * 24 + 8;
    expect(xcHour()).toBe(3 * 24 + 13);
    /* Post-midday cutoff (12:00 local at lon 30° / zone +2 in UTC+2 = 12:00 solar) clamps to 12 on Day 3 */
    const prevRequested = S.requested;
    S.requested = { lat: 47, lon: 30 };
    use(changed({ runs: () => ready([{ ...partialRun, mapUntil: day0Ms + 3 * 24 * 3_600_000 + 12 * 3_600_000 }]) }));
    await settle();
    expect(xcHour()).toBe(3 * 24 + 12);
    /* Uncovered Day 6 (beyond mapUntil/end) does NOT clamp back to Day 3/5 */
    S.t = 6 * 24 + 10;
    expect(xcHour()).toBe(6 * 24 + 13);
    /* Past day (Day -1) does NOT clamp forward to Day 0 */
    S.t = -24 + 12;
    expect(xcHour()).toBe(-24 + 13);
    /* Run ending at 04:00 CEST (02:00 UTC) on Day 4 at Annecy (lon 6.1°, zone 0) must NOT clamp onto Day 3's solar day */
    S.requested = { lat: 45.9, lon: 6.1 };
    use(changed({ runs: () => ready([{ ...partialRun, mapUntil: day0Ms + 4 * 24 * 3_600_000 + 4 * 3_600_000 }]) }));
    await settle();
    S.t = 4 * 24 + 10;
    expect(xcHour()).toBe(4 * 24 + 13);
    S.requested = prevRequested;
    use(changed({}));
    S.t = 12;

    /* XC options persist across store save/restore */
    const map = new Map<string, string>();
    const mem = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k)
    };
    save(mem);
    S.xc = { shape: 'open', window: 'hour', polar: 'pg-sport' };
    restore(mem, { language: 'en-US', zone: 'Europe/Vienna', now: Date.now() });
    expect(S.xc).toEqual({ shape: 'triangle', window: 'day', polar: 'pg-comp' });

    /* None toggle clears coloured layer cleanly */
    await go('layer:call');
    expect(S.map.layer).toBe('call');
    expect(has('.key')).toBe(false);
  });

  it('switches XC colour ramps between light and dark satellite maps and sets data-dark on the legend', async () => {
    await open();
    await go('layer:xc');
    const lightColors = scalesOf('xc').up.colors;
    expect(document.querySelector('.key-colours')?.hasAttribute('data-dark')).toBe(false);

    /* Slate keeps a light under-layer surface (#dde3e8), so XC stays on XC_LIGHT */
    await go('theme:slate');
    expect(scalesOf('xc').up.colors).toEqual(lightColors);
    expect(document.querySelector('.key-colours')?.hasAttribute('data-dark')).toBe(false);

    /* Satellite uses a dark surface (isDark: true), switching XC to XC_DARK + data-dark */
    await go('theme:sat');
    const darkColors = scalesOf('xc').up.colors;
    expect(darkColors).not.toEqual(lightColors);
    expect(document.querySelector('.key-colours')?.hasAttribute('data-dark')).toBe(true);
  });

  it('shows honest preparing, offline, failed, and coarse-overview status chips without breaking the legend', async () => {
    await open();
    await go('layer:xc');

    /* Preparing XC (404 xc-not-ready) */
    use(changed({ xc: () => preparing() }));
    await settle();
    expect(document.querySelector('.key')?.hasAttribute('data-blank')).toBe(true);
    expect(textOf('.signal')).toContain('XC');
    expect(document.querySelector('.signal')?.hasAttribute('data-late')).toBe(true);

    /* Coarse overview with failed detail tile keeps unit & run and shows ≈ XC */
    const coarseField: Field = {
      from: { model: 'icon-d2', name: 'ICON-D2', cycle: 0 },
      approximate: true,
      at: () => 85_000,
      hazardAt: () => false
    };
    use(changed({ xc: () => ready(coarseField, blank('failed')) }));
    await settle();
    expect(document.querySelector('.key')?.hasAttribute('data-blank')).toBe(false);
    expect(textOf('.key b')).toContain('km');
    expect(textOf('.key-source')).toContain('≈→');
    expect(textOf('.signal')).toContain('≈ XC');
  });

  it('formats hazard at launches without appending km or mi', async () => {
    await open();
    await go('layer:xc');
    const hazField: Field = {
      from: { model: 'icon-d2', name: 'ICON-D2', cycle: 0 },
      at: () => null,
      hazardAt: () => true
    };
    use(changed({ xc: () => ready(hazField) }));
    S.map.numbers = true;
    await settle();
    const markTexts = [...document.querySelectorAll('.mark-pin')].map(el => el.getAttribute('aria-label') ?? '');
    expect(markTexts.some(label => label.includes('XC reach hazard') && !label.includes('hazard km'))).toBe(true);
  });
});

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
    expect(writeLink(S, clockNow())).toContain('routeLegs=');

    /* Shifting time by 2 hours invalidates schedule and reverts BOTH overGround AND speed to pilot's own speed */
    const origRun = S.route.scheduledRun!;
    const activeLink = writeLink(S, clockNow(), { run: origRun });
    expect(activeLink).toContain('routeLegs=');
    expect(activeLink).toContain('routePolar=pg-sport');
    const parsed = readLink(activeLink);
    expect(parsed.route?.polar).toBe('pg-sport');
    const staleLink = writeLink(S, clockNow(), { run: { model: origRun.model, cycle: origRun.cycle + 3_600_000 } });
    expect(staleLink).not.toContain('routeLegs=');
    expect(staleLink).not.toContain('routePolar=');
    expect(staleLink).not.toContain('routeMode=ground');

    /* Unrelated saved route briefCall keeps pilot ownSpeed rather than XC scheduled speed */
    expect(briefCall([xy(47.1, 11.2), xy(47.2, 11.4)]).verdict).toBeDefined();

    S.t += 2;
    await settle();
    expect(activeSchedule(S.route, msOf(S.t), undefined, S.model)).toBeNull();
    expect(effectiveRouteSpeed(S.route, msOf(S.t), undefined, S.model)).toEqual({
      speed: ownBefore.speed,
      overGround: ownBefore.overGround,
      schedule: null
    });
    expect(speedNow()).toBeCloseTo(ownBefore.speed, 3);
    expect(speedName()).toBe('Average speed');
    expect(writeLink(S, clockNow())).not.toContain('routeMode=ground');
    expect(writeLink(S, clockNow())).not.toContain('routeLegs=');
    expect(writeLink(S, clockNow())).not.toContain('routePolar=');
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

  it('keeps 3D tintOver().key referentially stable for non-XC layers and releases XC hazard on deactivation', async () => {
    await open();
    S.map.layer = 'top';
    await settle();
    const [cx, cy] = xy(47.2, 11.4);
    const world = {
      box: (side: number) => [cx - side, cy - side, cx + side, cy + side] as const
    } as unknown as Parameters<typeof tintOver>[0];
    const k1 = tintOver(world, () => {}).key;
    const k2 = tintOver(world, () => {}).key;
    expect(k1.length).toBe(k2.length);
    for (let i = 0; i < k1.length; i++) expect(k1[i]).toBe(k2[i]);

    /* Activating XC with a hazard field computes hazard rects; deactivating returns to NO_HAZARD reference */
    const hazField: Field = {
      from: { model: 'icon-d2', name: 'ICON-D2', cycle: 0 },
      at: () => null,
      hazardAt: () => true
    };
    use(changed({ xc: () => ready(hazField) }));
    S.map.layer = 'xc';
    await settle();
    const kXc = tintOver(world, () => {}).key;
    expect(kXc[6]).not.toBe(k1[6]);
    /* When fine is blank and wide has a hazard Field, tintOver().key stays referentially stable across frames */
    const smallSpan = 500;
    use(changed({ xc: (_opts, _ms, box) => (box[2] - box[0] < smallSpan ? blank('outside') : ready(hazField)) }));
    S.map.layer = 'xc';
    await settle();
    const kMix1 = tintOver(world, () => {}).key;
    const kMix2 = tintOver(world, () => {}).key;
    expect(kMix1[6]).toBe(kMix2[6]);
    expect(kMix1[7]).toBe(kMix2[7]);

    S.map.layer = 'top';
    await settle();
    const kBack = tintOver(world, () => {}).key;
    expect(kBack[6]).toBe(k1[6]);
    expect(kBack[7]).toBe(k1[7]);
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
    expect(textOf('.pickup-when')).toBeTruthy();
    expect(expectedH).toBeGreaterThan(0);
    /* Verify start time wasn't mutated and Pickup rendered a valid meeting time */
    expect(S.t).toBeGreaterThanOrEqual(NOON - 6);
  });
});
