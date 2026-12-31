import { expect, it } from 'vitest';
import { creditOf, creditsIn, wordsOf } from './credits.ts';

const SOURCES = [
  { attribution: '<a href="https://x">&copy; World</a>' },
  { attribution: 'Tirol &amp; Co', bounds: [[10, 46, 13, 48]] as const },
  { attribution: 'Close up', minZoom: 14 },
  { attribution: 'Snow', seasons: ['q1'] }
];
it('are those of the providers in view', () => {
  expect(creditsIn(SOURCES, [11, 47, 11.5, 47.5], 11)).toEqual([
    { name: '© World', url: 'https://x/' },
    { name: 'Tirol & Co' }
  ]);
  expect(creditsIn(SOURCES, [170, -45, 171, -44], 15)).toEqual([
    { name: '© World', url: 'https://x/' },
    { name: 'Close up' }
  ]);
});
it('are plain text with only safe https links', () => {
  expect(wordsOf('<img src=x onerror=alert(1)>  Name <b>of</b>\n it')).toBe('Name of it');
  expect(creditOf('<a href="javascript:alert(1)">Bad</a>')).toEqual({ name: 'Bad' });
  expect(creditOf('<a href="https://user:pass@evil.test/">Bad</a>')).toEqual({ name: 'Bad' });
  expect(creditOf('<a href="http://plain.test/">Plain</a>')).toEqual({ name: 'Plain' });
  expect(creditOf('<a href="https://www.swisstopo.admin.ch/" target="_blank">© swisstopo</a>')).toEqual({
    name: '© swisstopo',
    url: 'https://www.swisstopo.admin.ch/'
  });
});
