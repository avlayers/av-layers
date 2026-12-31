import { describe, expect, it } from 'vitest';
import { encodeSchedule, readSchedule, scheduleKmh } from './schedule.ts';

it('keeps half-step speed rounding stable in shared links', () => {
  expect(scheduleKmh(10.0125)).toBe(36.04);
});

const POLARS = ['pg-club', 'pg-sport', 'pg-comp', 'hang-glider'] as const;
const LIVE_BUILD = '20260814T060000Z-12345678-1234-4123-8123-123456789abc';
const CYCLE = Date.UTC(2026, 7, 14, 6);
const START = Date.UTC(2026, 7, 14, 12);

const sample = {
  model: 'icon-eu',
  cycle: CYCLE,
  buildId: LIVE_BUILD,
  startMs: START,
  polar: 'pg-sport' as const,
  speed: 27 / 3.6,
  launchDwellS: 600,
  legSpeeds: [21.6 / 3.6, 32.45 / 3.6]
};

describe('routeSchedule codec', () => {
  it('round-trips live and sample build identities with bounded wire precision', () => {
    for (const value of [
      sample,
      { ...sample, buildId: 'sample', polar: 'hang-glider' as const, launchDwellS: 0 },
      { ...sample, speed: 5 / 3.6, launchDwellS: 43_200, legSpeeds: Array<number>(12).fill(150 / 3.6) }
    ]) {
      const wire = encodeSchedule(value);
      expect(wire.length).toBeLessThanOrEqual(256);
      const decoded = readSchedule(wire, value.startMs, value.legSpeeds.length, POLARS);
      expect(decoded).not.toBeNull();
      expect(decoded).toMatchObject({
        model: value.model,
        cycle: value.cycle,
        buildId: value.buildId,
        startMs: value.startMs,
        polar: value.polar,
        launchDwellS: value.launchDwellS
      });
      expect(decoded!.speed).toBeCloseTo(value.speed, 4);
      decoded!.legSpeeds.forEach((v, i) => expect(v).toBeCloseTo(value.legSpeeds[i]!, 4));
    }
  });

  it('rejects malformed, out-of-range, oversized, or missing-identity schedules', () => {
    const valid = encodeSchedule(sample);
    const parts = valid.split(',');
    const withSlot = (index: number, replacement: string): string =>
      parts.map((part, i) => (i === index ? replacement : part)).join(',');

    for (const [label, text, startMs, legs] of [
      ['null', null, START, 2],
      ['empty', '', START, 2],
      ['over 256 chars', `${valid},${'25,'.repeat(80)}25`, START, 83],
      ['zero legs', valid, START, 0],
      ['too many legs', `${valid},${Array<number>(11).fill(25).join(',')}`, START, 13],
      ['wrong version 2', withSlot(0, '2'), START, 2],
      ['wrong version 0', withSlot(0, '0'), START, 2],
      ['missing model', withSlot(1, ''), START, 2],
      ['invalid model chars', withSlot(1, 'ICON_EU'), START, 2],
      ['missing cycle', withSlot(2, ''), START, 2],
      ['short cycle', withSlot(2, '123456'), START, 2],
      ['missing buildId', withSlot(3, ''), START, 2],
      ['non-canonical buildId', withSlot(3, 'custom-build-1'), START, 2],
      ['mismatched startMs', withSlot(4, String(START + 60_000)), START, 2],
      ['NaN startMs', withSlot(4, 'NaN'), Number.NaN, 2],
      ['unknown polar', withSlot(5, 'tandem'), START, 2],
      ['average speed too low', withSlot(6, '4.99'), START, 2],
      ['average speed too high', withSlot(6, '80.01'), START, 2],
      ['average speed extra precision', withSlot(6, '27.125'), START, 2],
      ['negative dwell', withSlot(7, '-10'), START, 2],
      ['dwell over max', withSlot(7, '43201'), START, 2],
      ['leg speed too low', withSlot(8, '1.79'), START, 2],
      ['leg speed too high', withSlot(8, '150.01'), START, 2],
      ['too few legs', parts.slice(0, -1).join(','), START, 2],
      ['too many legs for route', `${valid},25`, START, 2]
    ] as const) {
      expect(readSchedule(text, startMs, legs, POLARS), label).toBeNull();
    }
  });
});
