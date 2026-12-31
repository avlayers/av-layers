import { beforeEach, describe, expect, it } from 'vitest';
import { clockAt, ready, type Feed, type Week } from '@av/feed';
import { callText, type Spot } from '@av/pilot';
import type { Hour } from '@av/air';
import { noon, slope } from '../../pilot/test/noon.ts';
import { assess, assessAll, assessPin } from './assessment.ts';
import { connect } from './feed.ts';
import { reset } from './state.ts';

const NOON_MS = noon().at;
const CLOCK = clockAt('Europe/Vienna', NOON_MS);
const T = 13;

const SPOT: Spot = slope({ id: 'elfer', alt: 1080, faces: 90, sectors: [0, 1, 2, 1, 0, 0, 0, 0] });

/** Sparse launch-file hour: surface E 2 m/s + single level aloft E 3 m/s at 1,750 m, no humidity levels. */
const SPARSE: Hour = {
  ...noon({ from: 90, speed: 7.2, ground: 1000 }),
  u: -2,
  v: 0,
  gust: 6,
  temp: null,
  dew: null,
  levels: [{ z: 1750, temp: null, dew: null, u: -3, v: 0, up: null }]
};
/** Overview-averaged hour: multi-level winds with `rough: 'nearby'` and no humidity profile. */
const OVERVIEW: Hour = {
  ...noon({ from: 90, speed: 12, ground: 1000 }),
  rough: 'nearby',
  temp: null,
  dew: null,
  levels: noon({ from: 90, speed: 12, ground: 1000 }).levels.map(level => ({ ...level, temp: null, dew: null }))
};
/** Unplaced low cloud on reduced data. */
const CLOUDY: Hour = { ...SPARSE, cover: { all: 0.8, low: 0.8, mid: null, high: null } };
/** Full point forecast at the same site. */
const DETAIL: Hour = noon({ from: 90, speed: 9, ground: 1000 });
/** Full point forecast that reverses to tailwind behind launch. */
const REVERSED: Hour = noon({ from: 270, speed: 14, ground: 1000 });

function connectFeed(reduced: Hour | null, detail: Hour | null = null): void {
  const week: Week | null = detail && { start: NOON_MS, at: () => detail, run: () => null };
  connect({
    online: true,
    subscribe: () => () => {},
    clock: () => CLOCK,
    airspace: () => ready([]),
    hoursAt: () => ready([reduced]),
    week: () => (week ? ready(week) : { state: 'loading' })
  } as unknown as Feed);
}

beforeEach(() => {
  reset();
});

describe('reduced launch qualification on pin and board (#1912)', () => {
  it.each([
    [
      'sparse launch-file wind',
      SPARSE,
      { verdict: 'ok', soft: true, reason: 'nearby' },
      'In limits, Approximate forecast'
    ],
    [
      'overview-averaged wind',
      OVERVIEW,
      { verdict: 'ok', soft: true, reason: 'nearby' },
      'In limits, Approximate forecast'
    ],
    [
      'unplaced low cloud',
      CLOUDY,
      { verdict: 'care', soft: true, reason: 'low-cloud' },
      'Marginal, Low cloud, incomplete'
    ]
  ])('agrees between pin and board for %s', (_name, hour, expected, label) => {
    connectFeed(hour);
    const pin = assessPin(SPOT, T, new Map([[SPOT.id, hour]]));
    const [board] = assessAll([SPOT], T);
    expect(pin.call).toMatchObject(expected);
    expect(board!.call).toMatchObject(expected);
    expect(callText(pin.call)).toBe(label);
    expect(callText(board!.call)).toBe(label);
  });

  it('produces identical results across pin, board, and detail after point detail arrives', () => {
    for (const [detail, expected] of [
      [DETAIL, { verdict: 'ok', soft: false, reason: null }],
      [REVERSED, { verdict: 'no', soft: false, reason: 'behind' }]
    ] as const) {
      reset();
      connectFeed(SPARSE, detail);
      /* Warm the week cache as when point detail arrives for the launch. */
      const page = assess(SPOT, T);
      const pin = assessPin(SPOT, T, new Map([[SPOT.id, SPARSE]]));
      const [board] = assessAll([SPOT], T);
      expect(page.call).toMatchObject(expected);
      expect(pin.call).toMatchObject(expected);
      expect(board!.call).toMatchObject(expected);
      expect([callText(pin.call), callText(board!.call)]).toEqual([callText(page.call), callText(page.call)]);
    }
  });
});
