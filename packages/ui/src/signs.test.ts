import { expect, it } from 'vitest';
import { icons, type IconName } from '@av/tokens/icons';
import { blankAt, chevronsSvg, iconAt, iconSvg, markAt, markSvg, type MarkKind } from './signs.ts';

const isClosed = (svg: string): boolean => {
  const open: string[] = [];
  for (const [, end, name, self] of svg.matchAll(/<(\/?)([a-zA-Z]+)[^>]*?(\/?)>/g)) {
    if (self) continue;
    if (!end) open.push(name!);
    else if (open.pop() !== name) return false;
  }
  return !open.length;
};
it('draws every icon as valid markup', () => {
  for (const id of Object.keys(icons) as IconName[]) {
    expect(isClosed(iconSvg(id)), id).toBe(true);
    expect(isClosed(iconAt(id, 1, 2)), id).toBe(true);
  }
  expect(isClosed(blankAt('x', { x: 0, y: 0, width: 100, height: 30 }, 'flag'))).toBe(true);
});
it('has a different shape for every verdict, checked in full or not', () => {
  const marks = (['ok', 'care', 'no'] as MarkKind[]).flatMap(kind => [
    markSvg(kind),
    markSvg(kind, 'md', { soft: true })
  ]);
  expect(marks.every(isClosed)).toBe(true);
  expect(new Set(marks).size).toBe(6);
});
it('centres icons and marks at their point', () => {
  expect(iconAt('flag', 50, 40, 'sm')).toContain('x="41" y="31"');
  expect(markAt('ok', 50, 40, 'md')).toContain('x="38" y="28"');
});
it('has an arrow for each m/s of a climb, up to three, and a dash without lift', () => {
  const arrows = (climb: number): number => chevronsSvg(climb).split('l6-5 6 5').length - 1;
  expect([0.2, 0.5, 1.4, 1.6, 2.4, 2.6, 5].map(arrows)).toEqual([0, 1, 1, 2, 2, 3, 3]);
  expect(chevronsSvg(0)).toContain('M6 13h12');
});
