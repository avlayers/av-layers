import { expect, it } from 'vitest';
import type { Air } from '@av/air';
import { clockRow } from './edges.ts';

/** The fields of an hour that the row reads. */
const airsOf = (
  hours: readonly number[],
  rough: 'outlook' | null = null,
  validAt = (hour: number) => hour
): readonly Air[] => hours.map(hour => ({ hour: { hour, rough, validAt: validAt(hour) } }) as unknown as Air);
const DAY = Array.from({ length: 17 }, (_, i) => 6 + i);
const row = (wide: number, now?: number, airs = airsOf(DAY)) =>
  clockRow(200, { airs, x: hour => hour * wide, ...(now === undefined ? {} : { now }) });
const numbers = (art: string): readonly number[] =>
  [...art.matchAll(/>(\d+)<\/text>/g)].map(([, hour]) => Number(hour));

it('writes the hours of the day on the ground, every second one where they are close', () => {
  expect(numbers(row(40))).toEqual(DAY);
  expect(numbers(row(18))).toEqual([6, 8, 10, 12, 14, 16, 18, 20, 22]);
});
it('puts the current hour on a chip, and leaves out those it would touch', () => {
  const art = row(18, 13);
  expect(numbers(art)).toEqual([6, 8, 10, 13, 16, 18, 20, 22]);
  expect(art.match(/time-chip/g)).toHaveLength(1);
  expect(art).toMatch(/data-now[^>]*>13</);
});
it('has no chip between two hours, where the chip would be off the time line', () => {
  const art = row(18, 13.4);
  expect(art).not.toMatch(/time-chip/);
  expect(numbers(art)).toEqual([6, 8, 10, 13, 16, 18, 20, 22]);
});
it('writes every hour of a day far ahead, where hours share a forecast', () => {
  const airs = airsOf(DAY, 'outlook', hour => Math.floor(hour / 3) * 3);
  expect(numbers(row(18, 13, airs))).toEqual([6, 8, 10, 13, 16, 18, 20, 22]);
  expect(row(18, 13, airs)).toMatch(/data-now[^>]*>13</);
});
