import { expect, it } from 'vitest';
import type { Air } from '@av/air';
import { clockRow } from './edges.ts';

const airs = Array.from({ length: 17 }, (_, i) => ({
  hour: { hour: 6 + i, rough: null }
})) as unknown as readonly Air[];
const row = (wide: number, now?: number) =>
  clockRow(200, { airs, x: hour => hour * wide, ...(now === undefined ? {} : { now }) });
const numbers = (art: string): readonly number[] =>
  [...art.matchAll(/>(\d+)<\/text>/g)].map(([, hour]) => Number(hour));

it('writes the hours of the day on the ground, every second one where they are close', () => {
  expect(numbers(row(40))).toEqual(airs.map(({ hour }) => hour.hour));
  expect(numbers(row(18))).toEqual([6, 8, 10, 12, 14, 16, 18, 20, 22]);
});
it('puts the current hour on a chip, and leaves out those it would touch', () => {
  const art = row(18, 13);
  expect(numbers(art)).toEqual([6, 8, 10, 13, 16, 18, 20, 22]);
  expect(art.match(/time-chip/g)).toHaveLength(1);
  expect(art).toMatch(/data-now[^>]*>13</);
});
