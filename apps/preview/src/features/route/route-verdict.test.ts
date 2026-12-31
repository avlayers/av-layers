import { expect, it } from 'vitest';
import type { StarFactor, UnitSystem } from '@av/client';
import type { Verdict } from '@av/client/route/reading';
import { verdictBadge } from './route-verdict';
import { hazardWord } from '../point/hazard-items';

const low = (clearanceM: number | null): Verdict => ({ kind: 'low', clearanceM });
it.each<[Verdict, UnitSystem, string, string | null, string]>([
  // The least clearance rounds down, signed and red where the ground stands above the ceiling.
  [low(-40), 'metric', 'below', '−50 m', 'Ceiling 50 m below ground'],
  [low(40), 'metric', 'warn', '0 m', 'Ceiling 0 m above ground'],
  [low(-210), 'metric', 'below', '−250 m', 'Ceiling 250 m below ground'],
  [low(140), 'metric', 'warn', '100 m', 'Ceiling 100 m above ground'],
  [low(-40), 'imperial', 'below', '−200 ft', 'Ceiling 200 ft below ground'],
  [low(40), 'imperial', 'warn', '100 ft', 'Ceiling 100 ft above ground'],
  [low(-210), 'imperial', 'below', '−700 ft', 'Ceiling 700 ft below ground'],
  [low(140), 'imperial', 'warn', '400 ft', 'Ceiling 400 ft above ground'],
  // Only a stretch's own ceiling came close: no figure the chart's crux would contradict.
  [low(null), 'metric', 'warn', null, 'Low ceiling'],
  [{ kind: 'crosswind', leg: 0, mps: 25 / 3.6 }, 'metric', 'warn', '25', 'Crosswind 25 km/h on leg 1'],
  [{ kind: 'headwind', leg: 1, mps: -25 / 3.6 }, 'metric', 'warn', '−25', 'Headwind 25 km/h on leg 2'],
  [{ kind: 'hazard', factor: 'storm' }, 'metric', 'hazard', null, 'Storm'],
  [{ kind: 'hazard', factor: 'gusts' }, 'metric', 'hazard', null, 'Gusts'],
  [{ kind: 'hazard', factor: 'unknown' }, 'metric', 'hazard', null, 'Hazard'],
  [{ kind: 'parent-hazard', model: 'RRFS', factor: 'gusts' }, 'metric', 'hazard', 'RRFS', 'RRFS Gusts'],
  [{ kind: 'unstable', advisory: 'storm-risk' }, 'metric', 'warn', null, 'Storm risk'],
  [{ kind: 'unstable', advisory: 'unstable' }, 'metric', 'warn', null, 'Unstable air'],
  [{ kind: 'advisory', factor: 'low-cloud' }, 'metric', 'warn', null, 'Low cloud'],
  [{ kind: 'advisory', factor: 'rain' }, 'metric', 'warn', null, 'Precip'],
  [{ kind: 'advisory', factor: 'gusts' }, 'metric', 'warn', null, 'Gusts'],
  [{ kind: 'advisory', factor: 'wind-low' }, 'metric', 'warn', null, 'Low-level wind'],
  [{ kind: 'advisory', factor: 'wind-aloft' }, 'metric', 'warn', null, 'Wind aloft'],
  [{ kind: 'weak' }, 'metric', 'weak', null, 'Weak lift'],
  [{ kind: 'nolift' }, 'metric', 'muted', '0', 'No lift'],
  [{ kind: 'none' }, 'metric', 'muted', null, 'No forecast'],
  // Unchecked hazard inputs never read as good.
  [{ kind: 'unchecked', m: 2000 }, 'metric', 'muted', '2,000 m', 'Incomplete · 2,000 m'],
  [{ kind: 'unchecked', m: null }, 'metric', 'muted', null, 'Incomplete'],
  [{ kind: 'ceiling', m: 2000, cloudBase: false }, 'metric', 'good', '2,000 m', 'Top of lift 2,000 m'],
  [{ kind: 'ceiling', m: 2000, cloudBase: true }, 'metric', 'good', '2,000 m', 'Cloud base 2,000 m']
])('badges %j in %s as %s %s: %s', (verdict, units, tone, figure, label) => {
  expect(verdictBadge(verdict, units)).toMatchObject({ tone, figure, label });
});

it('names a hazard with its own word, missing data included, and Hazard for one without a word', () => {
  expect(['storm', 'hazard-data-missing', 'climb', 'unknown', null].map(f => hazardWord(f as StarFactor | 'unknown' | null))).toEqual(['Storm', 'Missing data', 'Hazard', 'Hazard', 'Hazard']);
});
