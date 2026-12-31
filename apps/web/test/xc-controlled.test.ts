import { describe, expect, it } from 'vitest';
import { LOADING, mapReading, type XcTask } from '@av/feed';
import { clockNow } from '../src/core/clock.ts';
import { routeRun } from '../src/core/forecast.ts';
import { readLink, writeLink } from '../src/core/link/index.ts';
import { S } from '../src/core/state.ts';
import { follow } from '../src/places/follow.ts';
import { routeShot } from '../src/share/shot/route.ts';
import { changed, DESKTOP, feed, find, go, has, open, resize, settle, textOf, use } from './app.ts';

describe('XC suggestions including controlled airspace', () => {
  it('warns on opt-in tasks and keeps the selected warning with the line on a phone', async () => {
    resize({ w: 320, h: 568 });
    await open('route', 'route-page:xc');
    const button = () => find('[data-act="xc-controlled"]');
    expect(button().getAttribute('aria-pressed')).toBe('false');
    expect(textOf('.xc-task')).not.toContain('Check clearance');
    const wasShown = S.map.airspace;
    const pending = changed({ xcRoutes: (...args) => (args[5] ? LOADING : feed.xcRoutes(...args)) });
    use(pending);
    await go('xc-controlled', 'route-xc:fai');
    expect([has('.xc-task'), S.route.points.length]).toEqual([false, 0]);
    await go('xc-controlled');
    expect([button().getAttribute('aria-pressed'), has('.xc-task')]).toEqual(['false', true]);
    const warned = (t: XcTask) => ({ ...t, dangerAirspace: true, windAdvisory: true });
    use(
      changed({
        xcRoutes: (...args) =>
          mapReading(feed.xcRoutes(...args), est => ({
            ...est,
            routes: est.routes.map(warned),
            alternatives: est.alternatives?.map(warned)
          }))
      })
    );
    await go('xc-controlled');
    expect(S.map.airspace).toBe(wasShown);
    for (const task of document.querySelectorAll('.xc-task')) {
      for (const label of ['Check clearance', 'Danger', 'Windy']) {
        expect(task.textContent).toContain(label);
        expect(task.getAttribute('aria-label')).toContain(label);
      }
    }
    await go('route-xc:fai');
    expect(S.page).toBeNull();
    expect(textOf('.head small')).toMatch(/^Check clearance/);
    expect(find('.head .title').getAttribute('aria-label')).toContain('Check clearance');
    expect(routeShot()?.svg).toContain('Check clearance');
    await go('route-speed:1', 'route-keep');
    const saved = S.routes[0]!;
    const link = writeLink(S, clockNow());
    expect(link).toContain('routeControlled=1');
    expect(link).not.toContain('routeSchedule=');
    await go('route-turn');
    expect(writeLink(S, clockNow())).not.toContain('routeControlled');
    await go('route-undo');
    expect(textOf('.head small')).toContain('Check clearance');
    await go('route-clear');
    follow(readLink(link));
    await go('route-page:xc');
    expect(button().getAttribute('aria-pressed')).toBe('false');
    expect(textOf('.head small')).toContain('Check clearance');
    await go('route-clear', 'route-load:' + saved.id);
    expect(textOf('.head small')).toContain('Check clearance');
  });

  it('keeps the selected warning after opting out and does not press the matching default task', async () => {
    resize(DESKTOP);
    await open('route', 'route-page:xc', 'xc-controlled', 'route-xc:fai');
    const pressed = () => find('[data-act="route-xc:fai"]').getAttribute('aria-pressed');
    expect(pressed()).toBe('true');
    const url = writeLink(S, clockNow(), { run: routeRun(), toDriver: true });
    expect(readLink(url).route?.controlled).toBe('include');
    await go('xc-controlled');
    expect(pressed()).toBe('false');
    expect(textOf('.head small')).toContain('Check clearance');
    expect(textOf('.xc-task')).not.toContain('Check clearance');
    S.t += 2;
    await settle();
    expect(writeLink(S, clockNow(), { run: routeRun() })).toContain('routeControlled=1');
    await go('route-xc:fai');
    expect(textOf('.head small')).not.toContain('Check clearance');
  });
});
