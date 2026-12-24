import { expect, it } from 'vitest';
import { creditsIn, wordsOf } from './photo.ts';

const SOURCES = [
  { attribution: '<a href="https://x">&copy; World</a>' },
  { attribution: 'Tirol &amp; Co', bounds: [[10, 46, 13, 48]] as const },
  { attribution: 'Close up', minZoom: 14 },
  { attribution: 'Snow', seasons: ['q1'] }
];
it('credits whoever took the pictures in view', () => {
  expect(creditsIn(SOURCES, [11, 47, 11.5, 47.5], 11)).toEqual(['© World', 'Tirol & Co']);
  expect(creditsIn(SOURCES, [170, -45, 171, -44], 15)).toEqual(['© World', 'Close up']);
});
it('shows words only', () => {
  expect(wordsOf('<img src=x onerror=alert(1)>  Name <b>of</b>\n it')).toBe('Name of it');
});
