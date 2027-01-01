import { describe, expect, it } from 'vitest';
import { xy } from '@av/pilot';
import { activeSchedule, checkSchedule } from './routes.ts';

const START = Date.UTC(2026, 7, 14, 12);
const RUN = { model: 'icon-eu', cycle: START - 3_600_000, buildId: 'sample' } as const;
const POINTS = [xy(47.1, 11.3), xy(47.2, 11.4), xy(47.1, 11.3)] as const;

const base = {
  points: POINTS,
  speed: 8,
  overGround: true,
  own: { speed: 6, overGround: false },
  legSpeeds: [7, 9],
  launchDwellS: 600,
  scheduledStartMs: START,
  scheduledRun: RUN,
  scheduledPolar: 'pg-sport' as const
};

describe('activeSchedule', () => {
  it('returns the schedule only for a matching multi-point route and run within 60 s', () => {
    expect(activeSchedule(base, START, RUN, null)).toMatchObject({
      ...RUN,
      polar: 'pg-sport',
      legSpeeds: [7, 9],
      launchDwellS: 600
    });
    expect(activeSchedule(base, START + 59_999, RUN, 'icon-eu')).not.toBeNull();
    expect(activeSchedule(base, START + 60_000, RUN, 'icon-eu')).toBeNull();
  });

  it('rejects <2 points, mismatched leg count, and NaN timestamps', () => {
    expect(activeSchedule({ ...base, points: [POINTS[0]], legSpeeds: [] }, START, RUN, null)).toBeNull();
    expect(activeSchedule({ ...base, points: [], legSpeeds: [] }, START, RUN, null)).toBeNull();
    expect(activeSchedule({ ...base, legSpeeds: [7] }, START, RUN, null)).toBeNull();
    expect(activeSchedule({ ...base, scheduledStartMs: Number.NaN }, START, RUN, null)).toBeNull();
    expect(activeSchedule(base, Number.NaN, RUN, null)).toBeNull();
    expect(activeSchedule(base, START, { ...RUN, buildId: 'other' }, null)).toBeNull();
    expect(activeSchedule(base, START, RUN, 'gfs')).toBeNull();
  });
});

it('distinguishes an ordinary route, a check in progress, and a failed or stale schedule', () => {
  expect(checkSchedule({ ...base, scheduledRun: null }, START, undefined).kind).toBe('ordinary');
  expect(checkSchedule(base, START, undefined).kind).toBe('pending');
  expect(checkSchedule(base, START, null).kind).toBe('unavailable');
  expect(checkSchedule(base, START + 3600000, undefined).kind).toBe('unavailable');
  expect(checkSchedule(base, START, { ...RUN, buildId: 'next' }).kind).toBe('unavailable');
  expect(checkSchedule(base, START, RUN).kind).toBe('verified');
});
