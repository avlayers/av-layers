/** V2 XC lockstep parity: Day start window default, Hour override, Launch -> Route 1-tap, FAI score badge, and Danger/cues. */
import { describe, expect, it } from 'vitest';
import { mapReading } from '@av/feed';
import { S } from '../src/core/state.ts';
import { changed, feed, go, open, PHONE, resize, settle, textOf, use } from './app.ts';

describe('XC whole-day defaults, FAI score badge, and 1-tap Launch -> Route', () => {
  it('defaults to Day start window, toggles to Hour, surfaces XContest points, FAI score badge, Danger cue, and opens Route from Launch in 1 tap', async () => {
    resize(PHONE);
    await open('open:elfer');
    const launchAt = S.site!.at;
    await go('route-from');
    expect([S.pane, S.page, S.route.points]).toEqual(['route', 'xc', [launchAt]]);

    /* Day mode finds tasks even when timeline is at night (02:00), whereas Hour mode reports Night */
    S.t = 2;
    await settle();
    expect(document.querySelectorAll('.xc-task')).toHaveLength(4);
    expect(textOf('.xc-task')).toMatch(/\d+ pt/);

    use(
      changed({
        xcRoutes: (...args) =>
          mapReading(feed.xcRoutes(...args), est => ({
            ...est,
            routes: est.routes.map((r, i) => (i === 0 ? { ...r, dangerAirspace: true } : r))
          }))
      })
    );
    await settle();
    expect(textOf('.xc-task')).toContain('Danger');
    use(feed);

    await go('xc-start:hour');
    await settle();
    expect(textOf('.wave-blank')).toContain('Night');

    await go('xc-start:day');
    await settle();
    await go('route-xc:fai');
    await settle();
    expect(textOf('.head small')).toMatch(/FAI \d+ pt/);
  });
});
