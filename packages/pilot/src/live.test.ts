import { describe, expect, it } from 'vitest';
import { freshness, runsAt, witness } from './live.ts';

describe('measured wind', () => {
  it('ages faster on a launch than on a mountain', () => {
    expect([
      freshness('freeflight', 3),
      freshness('freeflight', 9),
      freshness('freeflight', 20),
      freshness('mountain', 20),
      freshness('pws', null)
    ]).toEqual(['live', 'aging', 'stale', 'aging', 'stale']);
  });
  it('gives each network the time it needs between two readings', () => {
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
  it('says how the day runs only with three readings', () => {
    const pair = (seen: number, said: number) => ({ seen, said });
    expect(runsAt([pair(5, 4), pair(6, 4)])).toBeNull();
    expect(runsAt([pair(5, 4), pair(7, 4), pair(6, 4), { seen: null, said: 4 }])).toBe(2);
  });
  it('speaks for a launch only from near by', () => {
    const said = [witness(0.6, 40), witness(4, 300), witness(4, 900), witness(12, 0)];
    expect(said).toEqual(['here', 'near', 'far', 'far']);
    expect([witness(1.2, -150), witness(1.3, 0), witness(1, 151)]).toEqual(['here', 'near', 'near']);
    expect([witness(6, -500), witness(6.1, 0), witness(6, 501)]).toEqual(['near', 'far', 'far']);
  });
  it('from a station that does not say how high it stands, never at the launch', () => {
    expect([witness(0, null), witness(6, null), witness(7, null)]).toEqual(['near', 'near', 'far']);
  });
});
