/** Reuse of loaded point detail on pins and board rows, with controls, sort order, and invalidation checks. */
import { describe, expect, it } from 'vitest';
import { blank, LOADING, mapReading, valueOf, type Feed } from '@av/feed';
import { windAt, type Hour, type Level } from '@av/air';
import { assess, detailVersion, invalidate, S } from '@av/state/testing';
import { fromRun } from '../../../packages/feed/src/standin.ts';
import type { Column } from '../../../packages/feed/src/live/maps/column.ts';
import { hourAt as mapHourAt, type Readers } from '../../../packages/feed/src/live/maps/hours.ts';
import { blow, noon } from '../../../packages/pilot/test/noon.ts';
import {
  barNow,
  changed,
  DESKTOP,
  eachHour,
  feed,
  find,
  findAll,
  go,
  headMark,
  headText,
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
const tilesFrom = (hour: Hour): Readers => {
  const heights = [20, 100, 250, 500, 1000, 1500, 2000, 3000];
  const levels = heights.map((height): Level => {
    const z = hour.ground + height;
    const { u, v } = windAt(hour, z)!;
    return { z, temp: null, dew: null, u, v, up: null };
  });
  const { base, clouds, top, climb } = hour.lift;
  return {
    winds: () => ({ ground: hour.ground, low: [hour.u!, hour.v!], levels }),
    bands: () => hour.bands,
    gust: () => hour.gust,
    rain: () => hour.rain,
    storm: () => hour.storm,
    cover: () => hour.cover.all,
    lowCover: () => hour.cover.low,
    lift: () => ({ base, clouds, climb, cloudTop: null, top })
  };
};
const columnFrom = ({ ground, sight, cover, risks, stars }: Hour): Column => ({
  ground,
  sight,
  mid: cover.mid,
  checks: () => ({ risks, stars })
});
const pinLabel = (id = 'elfer') => nameOf(`.mark-pin[data-id=${id}]`);
const pinDataset = (id = 'elfer') => ({ ...find(`.mark-pin[data-id=${id}] .mark`).dataset });
const rowLabel = (id = 'elfer') => nameOf(`.board-row[data-act="open:${id}"], button[data-act="open:${id}"]`);
const rowOrder = () =>
  findAll<HTMLElement>('.board-row[data-act^="open:"], .board-week button[data-act^="open:"]').map(el =>
    el.dataset['act']!.slice(5)
  );

describe('loaded launch detail', () => {
  it('keeps the full lee profile verdict on the pin and board after closing Elfer', async () => {
    const full = leeProfile(true);
    const reduced = leeProfile(false);
    use(changed({ launchHours: reduced.launchHours }, full));
    await open('open:elfer');
    const spot = S.site!;
    expect(assess(spot, NOON).call).toMatchObject({ verdict: 'no', reason: 'lee', soft: false });
    const openLabel = pinLabel();
    expect(openLabel).toMatch(/^Elfer, No-go/);
    expect(barNow().verdict).toBe('no');

    await go('close');
    expect(pinDataset()).toMatchObject({ verdict: 'no' });
    expect(pinDataset()['soft']).toBeUndefined();
    expect(pinLabel()).toBe(openLabel);
    expect(barNow().verdict).toBe('no');
    expect(assess(spot, NOON).call).toMatchObject({ verdict: 'no', reason: 'lee', soft: false });

    await go('board');
    expect(rowLabel()!.startsWith(`${openLabel}, `)).toBe(true);
    expect(rowLabel()).toMatch(/, top of lift \d+ m MSL, climbs [\d.]+ m\/s$/);
    expect(barNow().verdict).toBe('no');

    await go('open:elfer');
    expect(headMark()).toBe('no');
    expect(pinLabel()).toBe(openLabel);
  });

  it('keeps an in-cloud verdict on the pin and board after closing Elfer', async () => {
    const inCloud = (base: Hour): Hour =>
      noon({
        at: base.at,
        hour: base.hour,
        validAt: base.validAt,
        cover: { all: 0.9, low: 0.9, mid: 0, high: 0 },
        wet: [[1500, 2450]]
      });
    const full = eachHour(inCloud);
    const reduced = changed(
      {
        launchHours: (view, ms, choice, step) =>
          mapReading(full.launchHours(view, ms, choice, step), hours => {
            const spots = valueOf(feed.launches(view)) ?? [];
            return new Map(
              spots.map(spot => {
                const hour = hours.get(spot.id);
                return [spot.id, hour ? mapHourAt(tilesFrom(hour), hour, spot, columnFrom(hour)) : null];
              })
            );
          })
      },
      full
    );
    use(reduced);
    await open('open:elfer');
    expect(headText()).toBe('Elfer, No-go, In cloud');
    expect(pinLabel()).toBe('Elfer, No-go, In cloud');
    expect(barNow().verdict).toBe('no');

    await go('close');
    expect(pinLabel()).toBe('Elfer, No-go, In cloud');
    expect(barNow().verdict).toBe('no');

    await go('board');
    expect(rowLabel()).toMatch(/^Elfer, No-go, In cloud, top of lift \d+ m MSL, climbs [\d.]+ m\/s$/);
    expect(barNow().verdict).toBe('no');

    await go('open:elfer');
    expect(headText()).toBe('Elfer, No-go, In cloud');
  });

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

  it('re-sorts board rows when a point week resolves mid-draw and avoids re-rendering on unrelated invalidations', async () => {
    const full = leeProfile(true);
    const reduced = leeProfile(false);
    resize(DESKTOP);
    use(changed({ launchHours: reduced.launchHours }, full));
    await open('open:elfer');
    await go('close', 'board');
    expect(rowLabel('elfer')).toMatch(/^Elfer, No-go/);

    /* Unrelated dataVersion() bump with unchanged week keeps the cached week without bumping detailVersion */
    const beforeVersion = detailVersion();
    invalidate();
    await settle();
    expect(detailVersion()).toBe(beforeVersion);
    expect(rowLabel('elfer')).toMatch(/^Elfer, No-go/);

    /* Reconnecting a feed whose batch says ok while point says no must re-sort Elfer below In limits rows */
    use(changed({ launchHours: reduced.launchHours }, leeProfile(true)));
    await settle();
    expect(rowLabel('elfer')).toMatch(/^Elfer, No-go/);
    const order = rowOrder();
    const elferIndex = order.indexOf('elfer');
    const okIndices = order.map((id, i) => (rowLabel(id)?.includes('In limits') ? i : -1)).filter(i => i >= 0);
    expect(elferIndex).toBeGreaterThan(-1);
    expect(okIndices.length).toBeGreaterThan(0);
    expect(elferIndex).toBeGreaterThan(Math.max(...okIndices));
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
