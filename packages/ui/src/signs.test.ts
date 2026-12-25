import { expect, it } from 'vitest';
import { icons, type IconName } from '@av/tokens/icons';
import { blankAt, escapeText, iconAt, iconSvg, markSvg, plainText, type MarkKind } from './signs.ts';

const closed = (svg: string): boolean => {
  const open: string[] = [];
  for (const [, end, name, self] of svg.matchAll(/<(\/?)([a-zA-Z]+)[^>]*?(\/?)>/g)) {
    if (self) continue;
    if (!end) open.push(name!);
    else if (open.pop() !== name) return false;
  }
  return !open.length;
};
it('draws every sign whole', () => {
  for (const id of Object.keys(icons) as IconName[]) {
    expect(closed(iconSvg(id)), id).toBe(true);
    expect(closed(iconAt(id, 1, 2)), id).toBe(true);
  }
});
it('gives every call its own shape', () => {
  const marks = (['ok', 'care', 'no', 'unknown', 'none'] as MarkKind[]).flatMap(kind => [
    markSvg(kind),
    markSvg(kind, 28, true)
  ]);
  expect(marks.every(closed)).toBe(true);
  expect(new Set(marks.slice(0, 6)).size).toBe(6);
});
it('keeps names out of the markup, and gives them back', () => {
  const name = '<b>"A&B" &gt; C</b>';
  expect(escapeText(name)).toBe('&lt;b&gt;&quot;A&amp;B&quot; &amp;gt; C&lt;/b&gt;');
  expect(plainText(escapeText(name))).toBe(name);
  expect(closed(blankAt('x', 0, 0, 100, 30, 'flag'))).toBe(true);
});
