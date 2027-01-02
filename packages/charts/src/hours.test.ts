import { expect, it } from 'vitest';
import { drawingText } from '@av/sky/svg';
import { hourRow } from './hours.ts';

const HOURS = Array.from({ length: 15 }, (_, i) => 6 + i);
const numbers = (w: number, now: number | null): readonly number[] =>
  [...drawingText(hourRow(HOURS, now, w)).matchAll(/>(\d+)<\/text>/g)].map(([, hour]) => Number(hour));

it('writes every hour where there is room, also on a phone, and else every second one', () => {
  expect(numbers(900, null)).toEqual(HOURS);
  expect(numbers(360, null)).toEqual(HOURS);
  expect(numbers(320, null)).toEqual([6, 8, 10, 12, 14, 16, 18, 20]);
});
it('always writes the current hour, and leaves out those it would touch', () => {
  expect(numbers(320, 13)).toEqual([6, 8, 10, 13, 16, 18, 20]);
  expect(numbers(320, 12)).toEqual([6, 8, 10, 12, 14, 16, 18, 20]);
});
