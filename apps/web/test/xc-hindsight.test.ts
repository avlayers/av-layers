/** V2 XC lockstep parity: Day start window default, Hour override, Launch -> Route 1-tap, FAI score badge, and Danger/cues. */
import { describe, expect, it, vi } from 'vitest';
import { clockAt, LOADING, mapReading, ready } from '@av/feed';
import { xy, type Pos } from '@av/pilot';
import { barsName, clockNow, keptRoute, leaveSections, middle, S } from '@av/state/testing';
import { inViewRoute, xcOrigin } from '../src/route/selection.ts';
import { handOver } from '../src/map/camera.ts';
import { changed, DESKTOP, feed, find, go, open, PHONE, resize, setLine, settle, textOf, use } from './app.ts';
import { finger } from './hand.ts';
import { unflyableEstimate } from './xc-crossing.ts';

describe('XC whole-day defaults, FAI score badge, and 1-tap Launch -> Route', () => {
  it.each([false, true])('keeps a press on its original task when the cache changes (redrawn: %s)', async redrawn => {
    resize(PHONE);
    let updated = false;
    let displayed: readonly Pos[] = [];
    use(
      changed({
        xcRoutes: (...args) =>
          mapReading(feed.xcRoutes(...args), result => {
            const triangle = result.routes.find(task => task.mode === 'fai')!;
            if (!updated) displayed = triangle.turnpoints.map(tp => tp.at);
            return updated
              ? {
                  ...result,
                  routes: result.routes.map(task => ({ ...task, turnpoints: [...task.turnpoints].reverse() }))
                }
              : result;
          })
      })
    );
    await open('route', 'route-page:xc');
    const row = find('[data-act="route-xc:fai"]');
    expect(row.textContent).toContain('FAI triangle');
    expect(displayed.length).toBeGreaterThanOrEqual(4);
    const press = finger(row).down(175, 551);
    await settle();
    expect(row.isConnected).toBe(true);
    updated = true;
    if (redrawn) await settle();
    press.up();
    // An intervening draw replaced the pressed task, so the gesture must do nothing.
    expect(S.route.points).toEqual(redrawn ? [] : displayed);
    if (redrawn) {
      expect(row.isConnected).toBe(false);
      await go('route-xc:fai');
      expect(S.route.points).toEqual([...displayed].reverse());
    }
  });

  it.each([PHONE, DESKTOP])('reads XC tasks with the layer picker open only if both panes fit ($w px)', async size => {
    resize(size);
    const read = vi.fn(feed.xcRoutes.bind(feed));
    use(changed({ xcRoutes: read }));
    await open('route', 'route-page:xc');
    read.mockClear();
    await go('layers', 'xc-polar:hang-glider');
    const visible = size === DESKTOP;
    expect(document.querySelector('.xc-task') !== null).toBe(visible);
    expect(read.mock.calls.some(args => args[2] === 'hang-glider')).toBe(visible);
    await go('layers');
    expect(find('[data-act="xc-polar:hang-glider"]').getAttribute('aria-checked')).toBe('true');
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
      expect([origin, ms, mode]).toEqual([place, clock.ms(clock.day(date) * 24 + 12), 'day']);
    expect([S.t, clockNow().date(Math.floor(S.t / 24))]).toEqual([t, date]);
  });

  it('starts at the open place with the Route button, keeps the scale, and sets the goal with the next tap', async () => {
    for (const size of [PHONE, DESKTOP]) {
      resize(size);
      await open('open:elfer');
      const { at } = S.site!;
      const { k } = S.map;
      await go('route');
      expect([S.pane, S.page, S.route.points, S.map.k]).toEqual(['route', 'xc', [at], k]);
      expect(document.querySelector('.tap-hint [aria-label]')?.getAttribute('aria-label')).toBe('Tap the map: goal');
      await go(`tap:${xy(47.2, 11.5).join()}`);
      expect([S.route.points.length, S.route.points[0]]).toEqual([2, at]);
    }
  });

  it('keeps a chosen start while the map moves to the goal, and after a drag of the start', async () => {
    resize(PHONE);
    await open('open:elfer', 'route');
    const [start] = S.route.points;
    const far = xy(47.6, 12.6);
    Object.assign(S.map, { x: far[0], y: far[1] });
    handOver();
    leaveSections();
    await settle();
    expect(inViewRoute()).toBe(true);
    await go(`tap:${far.join()}`);
    expect([S.route.points.length, S.route.points[0]]).toEqual([2, start]);
    await go('route-undo', 'route-clear', `tap:${start!.join()}`, 'route-page:xc', `tap:${xy(47.15, 11.35).join()}`);
    expect(S.route.points).toHaveLength(1);
  });

  it('starts a new search with a tap beside the task picked from a chosen start', async () => {
    resize(DESKTOP);
    await open('open:elfer', 'route', 'route-xc:open');
    expect(S.route.points.length).toBeGreaterThan(1);
    await go(`tap:${xy(47.15, 11.35).join()}`);
    expect(S.route.points).toHaveLength(1);
  });

  it('goes back to the route below a place with the Route button, and starts at a place that still loads', async () => {
    for (const size of [PHONE, DESKTOP]) {
      resize(size);
      await open('route', 'route-load:rofan');
      const { points } = S.route;
      await go('open:elfer', 'route');
      expect([S.pane, S.route.points]).toEqual(['route', points]);
    }
    await open('route', 'route-clear', 'open:elfer');
    const elfer = S.site!.at;
    await go('route');
    expect(S.route.points).toEqual([elfer]);
    await open('close');
    Object.assign(S, { pane: 'launch', site: null, requested: { lat: 47.16, lon: 11.86 } });
    expect(document.querySelector('[data-act="offer"]')).toBeNull();
    await go('route');
    expect(S.route.points).toEqual([xy(47.16, 11.86)]);
  });

  it('picks another route of the same type and marks only that one', async () => {
    resize(DESKTOP);
    await open('route', 'route-page:xc', 'route-xc:open');
    const best = S.route.points;
    const pressed = () =>
      [...document.querySelectorAll('.xc-task[aria-pressed="true"]')].map(row => row.getAttribute('data-act'));
    expect(pressed()).toEqual(['route-xc:open']);
    const row = (id: string) => document.querySelector(`[data-act="route-xc:${id}"]`)!;
    expect(row('open').getAttribute('aria-label')).toContain(', SW, ');
    expect(row('open.1').getAttribute('aria-label')).toContain(', NW, ');
    expect(row('open').querySelector('svg')!.innerHTML).not.toBe(row('open.1').querySelector('svg')!.innerHTML);
    await go('route-xc:open.1');
    expect(S.route.points).not.toEqual(best);
    expect([S.route.suggestedMode, pressed()]).toEqual(['open', ['route-xc:open.1']]);
    const seen = vi.spyOn(Element.prototype, 'scrollIntoView');
    await go('route-page:legs', 'route-page:xc');
    expect(seen).not.toHaveBeenCalled();
    resize(PHONE);
    await go('route-page:legs', 'route-page:xc');
    expect(seen.mock.contexts).toEqual([row('open.1')]);
  });

  it('defaults to Day start window, toggles to Hour, surfaces XContest points, FAI score badge, Danger/Model-edge cues, and opens Route from Launch in 1 tap', async () => {
    resize(PHONE);
    await open('open:elfer');
    const launchAt = S.site!.at;
    await go('route-from');
    expect([S.pane, S.page, S.route.points]).toEqual(['route', 'xc', [launchAt]]);

    /* Day mode finds tasks even when timeline is at night (02:00), whereas Hour mode reports Night */
    S.t = 2;
    await settle();
    expect(document.querySelectorAll('.xc-task')).toHaveLength(7);
    expect(textOf('.xc-task')).toMatch(/\d+ pt/);

    use(
      changed({
        xcRoutes: (...args) =>
          mapReading(feed.xcRoutes(...args), est => ({
            ...est,
            routes: est.routes.map((r, i) => {
              if (i === 0) return { ...r, dangerAirspace: true };
              return i === 1 ? { ...r, windAdvisory: true, domainClipped: true, robustLate30m: false } : r;
            })
          }))
      })
    );
    await settle();
    expect(textOf('.xc-task')).toContain('Danger');
    const flat = find('[data-act="route-xc:flat"]');
    expect(flat.textContent).toContain('Windy');
    expect(flat.textContent).toContain('Model edge');
    expect(flat.getAttribute('aria-label')).toContain('Windy, Model edge, Tight window');
    use(feed);

    await go('xc-start:hour');
    await settle();
    expect(textOf('.wave-blank')).toContain('Night');

    await go('xc-start:day');
    await settle();
    await go('route-xc:fai');
    await settle();
    expect(textOf('.head small')).toMatch(/FAI \d+ pt/);

    /* Desktop S.words = true: Search -> go-launch -> Route starts there in place of a persisted off-screen route */
    resize(DESKTOP);
    await open(setLine(xy(47.39, 11.18), xy(47.41, 11.22)), 'close');
    S.words = true;
    await go('show:search', 'go-launch:47.16,11.86,Mt John');
    const atSearch = [S.map.x, S.map.y] as const;
    const found = S.site!.at;
    await go('route');
    expect([S.route.points, [S.map.x, S.map.y]]).toEqual([[found], atSearch]);

    /* Manual pan/zoom inside Route before Leave still resumes off-screen Rofan on Route, while panning after Leave starts at the open launch */
    await open('open:elfer', 'route', 'route-load:rofan');
    const rofanLen = S.route.points.length;
    S.map.x += 12;
    handOver();
    leaveSections();
    await settle();
    await go('leave', 'route');
    expect(S.route.points.length).toBe(rofanLen);
    await go('leave');
    Object.assign(S.map, { x: S.map.x - 900, k: 8 });
    handOver();
    leaveSections();
    await settle();
    const elfer = S.site!.at;
    await go('route');
    expect(S.route.points).toEqual([elfer]);

    /* Cross-timezone Launch -> Route -> XC pan updates middle() and queries origin's local solar day */
    const now = Date.UTC(2026, 7, 13, 8, 6);
    const laClock = clockAt('America/Los_Angeles', now);
    const nzClock = clockAt('Pacific/Auckland', now);
    const tzAt = ({ lon }: { readonly lon: number }) => (lon > 11.6 ? nzClock : laClock);
    const xcSpy = vi.fn(feed.xcRoutes.bind(feed));
    use(changed({ clock: tzAt, xcRoutes: xcSpy }));
    await open('close', 'route', 'route-page:xc');
    const east = xy(47.16, 11.86);
    Object.assign(S.map, { x: east[0], y: east[1], k: 8 });
    handOver();
    leaveSections();
    await settle();
    expect(middle().lon).toBeCloseTo(11.86, 1);
    const [pannedOrig, pannedQMs] = xcSpy.mock.calls.at(-1)!;
    expect(pannedOrig.lon).toBeCloseTo(11.86, 1);
    expect(((nzClock.t(pannedQMs) % 24) + 24) % 24).toBeCloseTo(12, 1);

    /* Async timezone upgrade on the same calendar date refreshes qMs, and offline skips relief DEM fetches */
    let tzLoaded = false;
    const pendingNzClock = { ...laClock, lack: LOADING };
    use(
      changed({
        clock: ({ lon }: { readonly lon: number }) => {
          if (lon <= 11.6) return laClock;
          return tzLoaded ? nzClock : pendingNzClock;
        },
        xcRoutes: xcSpy
      })
    );
    await settle();
    tzLoaded = true;
    use(changed({ clock: tzAt, xcRoutes: xcSpy }));
    await settle();
    const [, upgradedQMs] = xcSpy.mock.calls.at(-1)!;
    expect(((nzClock.t(upgradedQMs) % 24) + 24) % 24).toBeCloseTo(12, 1);

    /* Unflyable trailing-hour timestamp uses panned origin's timezone (14:00 NZST vs 19:00 PDT) */
    use(
      changed({
        clock: tzAt,
        xcRoutes: () =>
          ready(
            unflyableEstimate('hazard', {
              cause: 'gusts',
              scope: 'start',
              windMps: 62 / 3.6,
              validTime: '2026-08-13T02:00:00.000Z'
            })
          )
      })
    );
    await settle();
    expect(textOf('.wave-blank')).toContain('14:00');

    const reliefSpy = vi.fn(feed.relief.bind(feed));
    use(changed({ online: false, relief: reliefSpy }));
    Object.assign(S.map, { x: east[0] + 15, y: east[1] - 10, k: 8 });
    handOver();
    leaveSections();
    await settle();
    expect(reliefSpy).not.toHaveBeenCalled();
    expect(textOf('.wave-blank')).toContain('No signal');
    use(feed);
  });

  it('releases the origin in the empty corner of a saved route and restores it along a visible leg', async () => {
    resize(DESKTOP);
    const panTo = async ([x, y]: readonly number[], k: number) => {
      Object.assign(S.map, { x, y, k });
      await settle();
    };
    const start = xy(47.16, 11.2);
    const end = xy(47.41, 11.86);
    await open(setLine(start, xy(47.41, 11.2), end), 'route-keep', 'route-page:xc');
    const line = S.route.points;
    S.extent = null;
    await panTo(xy(47.16, 11.86), 8);
    expect([inViewRoute(), xcOrigin()[1], barsName() === 'Start']).toEqual([false, false, false]);
    expect(xcOrigin()[0]?.lon).toBeCloseTo(11.86, 1);
    await panTo(xy(47.41, 11.6), 8);
    expect([inViewRoute(), xcOrigin()[1], barsName()]).toEqual([true, true, 'Start']);
    expect(xcOrigin()[0]?.lon).toBeCloseTo(11.2, 1);
    expect(keptRoute(line)?.points).toEqual(line);
  });
});
