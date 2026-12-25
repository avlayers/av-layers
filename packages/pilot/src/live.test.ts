import { describe, expect, it } from 'vitest';
import { closeness, freshness, medianDifference } from './live.ts';

describe('measured wind', () => {
  it('gets old faster at a launch than on a mountain', () => {
    expect([
      freshness('freeflight', 3),
      freshness('freeflight', 9),
      freshness('freeflight', 20),
      freshness('mountain', 20),
      freshness('pws', null)
    ]).toEqual(['live', 'aging', 'stale', 'aging', 'stale']);
  });
  it('gets old at the rate of each network', () => {
    const windows = {
      freeflight: [4, 15],
      synoptic: [10, 30],
      pws: [10, 30],
      marine: [10, 30],
      mountain: [15, 45]
    } as const;
    for (const kind of Object.keys(windows) as (keyof typeof windows)[]) {
      const [aging, stale] = windows[kind];
      const said = [aging, aging + 1, stale, stale + 1].map(minutes => freshness(kind, minutes));
      expect([kind, ...said]).toEqual([kind, 'live', 'aging', 'aging', 'stale']);
    }
  });
  it('is compared with the forecast from three readings on', () => {
    const pair = (measured: number, forecast: number) => ({ measured, forecast });
    expect(medianDifference([pair(5, 4), pair(6, 4)])).toBeNull();
    expect(medianDifference([pair(5, 4), pair(7, 4), pair(6, 4), { measured: null, forecast: 4 }])).toBe(2);
  });
  it('represents a launch only from nearby', () => {
    const said = [closeness(0.6, 40), closeness(4, 300), closeness(4, 900), closeness(12, 0)];
    expect(said).toEqual(['here', 'near', 'far', 'far']);
    expect([closeness(1.2, -150), closeness(1.3, 0), closeness(1, 151)]).toEqual(['here', 'near', 'near']);
    expect([closeness(6, -500), closeness(6.1, 0), closeness(6, 501)]).toEqual(['near', 'far', 'far']);
  });
  it('is never at the launch if the height of the station is unknown', () => {
    expect([closeness(0, null), closeness(6, null), closeness(7, null)]).toEqual(['near', 'near', 'far']);
  });
});
