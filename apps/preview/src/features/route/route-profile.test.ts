import { expect, it } from 'vitest';
import { clockText } from './route-profile';

it('leads an arrival on a later local day with its weekday and rounds to the nearest minute', () => {
  // 1 Jan 1970 was a Thursday; Auckland is 12 h ahead of UTC then.
  const start = 3 * 3_600_000, next = start + 22 * 3_600_000;
  expect([clockText(start + 3_600_000, 'UTC', start), clockText(next, 'UTC', start), clockText(next, 'Pacific/Auckland', start), clockText(Infinity, 'UTC', start)])
    .toEqual(['04:00', 'Fri 01:00', 'Fri 13:00', '—']);
  // Nearest-minute rounding matches Glide's duration (e.g. 2.7 km at 36 km/h = 4m30s -> +5 min).
  expect(clockText(start + 270_000, 'UTC', start)).toBe('03:05');
  expect(clockText(start + 269_000, 'UTC', start)).toBe('03:04');
});
