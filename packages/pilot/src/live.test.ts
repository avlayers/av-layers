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
  it('says how the day runs only with three readings', () => {
    const pair = (seen: number, said: number) => ({ seen, said });
    expect(runsAt([pair(5, 4), pair(6, 4)])).toBeNull();
    expect(runsAt([pair(5, 4), pair(7, 4), pair(6, 4), { seen: null, said: 4 }])).toBe(2);
  });
  it('speaks for a launch only from near by', () => {
    const said = [witness(0.6, 40), witness(4, 300), witness(4, 900), witness(12, 0)];
    expect(said).toEqual(['here', 'near', 'far', 'far']);
  });
});
