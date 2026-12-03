import { expect, it } from 'vitest';
import { pointCoordsText } from './command-handlers';

it('copies coordinates as decimal degrees, latitude first, the way other map apps paste them', () => {
  expect(pointCoordsText({ lat: -45.031214, lon: 168.662699 })).toBe('-45.03121, 168.66270');
  // A longitude past the dateline wraps into -180 … 180.
  expect(pointCoordsText({ lat: 10, lon: 190 })).toBe('10.00000, -170.00000');
});
