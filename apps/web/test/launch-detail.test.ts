/** Reuse of loaded point detail on pins and board rows, with controls and invalidation checks. */
import { describe, expect, it } from 'vitest';
import { blank, LOADING, mapReading, type Feed } from '@av/feed';
import type { Level } from '@av/air';
import { fromRun } from '../../../packages/feed/src/standin.ts';
import { blow } from '../../../packages/pilot/test/noon.ts';
import { invalidate } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import {
  barNow,
  changed,
  DESKTOP,
  eachHour,
  feed,
  go,
  headMark,
  nameOf,
  NOON,
  open,
  resize,
  settle,
  use,
  withHours
} from './app.ts';
import { calm, calmWeek, STORM } from './weather.ts';

const ELFER_ALT = 1790;
const levelAt = (z: number, from: number, speed: number): Level => ({
  z,
  temp: 14,
  dew: -1,
  up: 0,
  ...blow(from, speed)
});
const leeLevels = (with750: boolean): readonly Level[] => [
  levelAt(ELFER_ALT + 20, 45, 10),
  levelAt(ELFER_ALT + 250, 45, 10),
  levelAt(ELFER_ALT + 500, 225, 16),
  ...(with750 ? [levelAt(ELFER_ALT + 750, 225, 24)] : []),
  levelAt(ELFER_ALT + 1000, 225, 16)
];
const leeProfile = (with750: boolean) =>
  eachHour(hour => calm(hour, { ground: ELFER_ALT, from: 45, speed: 10, levels: leeLevels(with750) }));
const pinLabel = (id = 'elfer') => nameOf(`.mark-pin[data-id=${id}]`);
const rowLabel = (id = 'elfer') => nameOf(`.board-row[data-act="open:${id}"], button[data-act="open:${id}"]`);

describe('loaded launch detail controls and invalidation', () => {
  it('reuses a less restrictive full forecast and leaves a different representative on its own data', async () => {
    const calmFull = calmWeek({ speed: 0 });
    const stormyBatch = calmWeek(STORM);
    const asked: string[] = [];
    use(
      changed(
        {
          launchHours: stormyBatch.launchHours,
          week: (place, choice, first) => {
            asked.push(`${place.lat.toFixed(4)},${place.lon.toFixed(4)}`);
            return calmFull.week(place, choice, first);
          }
        },
        calmFull
      )
    );
    await open();
    expect(pinLabel('seegrube')).toMatch(/^Seegrube, In limits/);
    expect(pinLabel('elfer')).toMatch(/^Elfer, No-go/);
    expect(asked.some(key => key.startsWith('47.0986,'))).toBe(false);

    await go('open:elfer');
    expect(headMark()).toBe('ok');
    expect(pinLabel('elfer')).toMatch(/^Elfer, In limits/);
    await go('close');
    expect(pinLabel('elfer')).toMatch(/^Elfer, In limits/);
    expect(barNow().verdict).toBe('ok');
    await go('board');
    expect(rowLabel('elfer')).toMatch(/^Elfer, In limits/);
  });

  it('respects model, hour, build changes, missing/offline/withdrawn detail, and makes zero extra point requests on a wide view', async () => {
    const full = leeProfile(true);
    const reduced = leeProfile(false);
    resize(DESKTOP);
    const requestedWeeks = new Set<string>();
    const counted = (base: Feed): Feed =>
      changed(
        {
          week: (place, choice, first) => {
            requestedWeeks.add(`${place.lat.toFixed(4)},${place.lon.toFixed(4)}|${choice.model ?? 'best'}`);
            return base.week(place, choice, first);
          }
        },
        base
      );
    use(counted(changed({ launchHours: reduced.launchHours }, full)));
    await open('open:elfer');
    await go('close');
    requestedWeeks.clear();
    await settle();
    expect([...requestedWeeks]).toEqual(['47.0986,11.3243|best']);
    expect(pinLabel('elfer')).toMatch(/^Elfer, No-go/);

    const byModel = withHours((hour, { choice: { model } }) =>
      hour ? calm(hour, { ground: ELFER_ALT, from: 45, speed: 10, levels: leeLevels(model !== 'gfs') }) : hour
    );
    use(changed({ launchHours: reduced.launchHours }, byModel));
    await settle();
    expect(pinLabel('elfer')).toMatch(/^Elfer, No-go/);
    S.model = 'gfs';
    await settle();
    expect(pinLabel('elfer')).toMatch(/^Elfer, In limits/);
    S.model = null;
    await settle();

    const byHour = withHours((hour, { t }) =>
      hour ? calm(hour, { ground: ELFER_ALT, from: 45, speed: 10, levels: leeLevels(t === NOON) }) : hour
    );
    use(changed({ launchHours: reduced.launchHours }, byHour));
    await settle();
    expect(pinLabel('elfer')).toMatch(/^Elfer, No-go/);
    S.t = NOON + 2;
    await settle();
    expect(pinLabel('elfer')).toMatch(/^Elfer, In limits/);
    S.t = NOON;
    await settle();

    await go('board');
    expect(rowLabel('elfer')).toMatch(/^Elfer, No-go/);
    use(changed({ launchHours: reduced.launchHours }, calmWeek({ speed: 6 })));
    await settle();
    expect(rowLabel('elfer')).toMatch(/^Elfer, In limits/);
    expect(pinLabel('elfer')).toMatch(/^Elfer, In limits/);

    use(changed({ launchHours: reduced.launchHours }, full));
    await settle();
    expect(pinLabel('elfer')).toMatch(/^Elfer, No-go/);
    for (const missing of [LOADING, blank('failed'), blank('offline')]) {
      use(changed({ week: () => missing, launchHours: reduced.launchHours }, full));
      await settle();
      expect(pinLabel('elfer')).toMatch(/^Elfer, In limits/);
    }
    use(
      changed(
        {
          online: false,
          week: () => blank('offline'),
          launchHours: view => mapReading(feed.launches(view), spots => new Map(spots.map(spot => [spot.id, null])))
        },
        full
      )
    );
    await settle();
    expect(pinLabel('elfer')).toBe('Elfer, No signal');

    let withdrawn = false;
    const withdrawable = withHours(hour =>
      hour
        ? fromRun(calm(hour, { ground: ELFER_ALT, from: 45, speed: 10, levels: leeLevels(true) }), () => withdrawn)
        : hour
    );
    use(changed({ launchHours: reduced.launchHours }, withdrawable));
    await settle();
    expect(pinLabel('elfer')).toMatch(/^Elfer, No-go/);
    withdrawn = true;
    invalidate();
    await settle();
    expect(pinLabel('elfer')).toMatch(/^Elfer, In limits/);
  });
});
