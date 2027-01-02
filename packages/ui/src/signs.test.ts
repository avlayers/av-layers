import { expect, it } from 'vitest';
import { drawingText } from '@av/sky/svg';
import { icons, type IconRef } from '@av/tokens/icons';
import { paneIcons } from '@av/tokens/pane-icons';
import { blankAt, iconAt, iconParts, markAt, markSvg, type MarkKind } from './signs.ts';

const iconSvg = (id: IconRef): string => drawingText(iconParts(id));

const isClosed = (svg: string): boolean => {
  const open: string[] = [];
  for (const [, end, name, self] of svg.matchAll(/<(\/?)([a-zA-Z]+)[^>]*?(\/?)>/g)) {
    if (self) continue;
    if (!end) open.push(name!);
    else if (open.pop() !== name) return false;
  }
  return !open.length;
};
const all: readonly (readonly [string, IconRef])[] = [
  ...Object.keys(icons).map(id => [id, id as IconRef] as const),
  ...Object.entries(paneIcons)
];
it('draws every icon, by name or by art, as valid markup', () => {
  for (const [name, id] of all) {
    expect(isClosed(iconSvg(id)), name).toBe(true);
    expect(isClosed(iconAt(id, 1, 2)), name).toBe(true);
    expect(iconSvg(id), name).toMatch(/<(?:path|circle|rect) /);
  }
  expect(isClosed(blankAt('x', { x: 0, y: 0, width: 100, height: 30 }, paneIcons.flag))).toBe(true);
});
it('keeps each icon in one set, so that none is sent twice', () => {
  const names = Object.keys(icons);
  expect(Object.keys(paneIcons).filter(name => names.includes(name))).toEqual([]);
  const arts = [...Object.values(icons), ...Object.values(paneIcons)];
  expect(new Set(arts).size).toBe(arts.length);
});
it('has a different shape for every verdict, checked in full or not', () => {
  const marks = (['ok', 'care', 'no'] as MarkKind[]).flatMap(kind => [
    markSvg(kind),
    markSvg(kind, 'md', { soft: true })
  ]);
  expect(marks.every(isClosed)).toBe(true);
  expect(new Set(marks).size).toBe(6);
});
it('draws no-go as a bar, so that it does not look like the X of Close', () => {
  for (const soft of [false, true])
    expect(markSvg('no', 'md', { soft }).match(/class="mark-sign" d="([^"]+)"/)?.[1]).toMatch(
      /^M[\d.]+ [\d.]+h[\d.]+$/
    );
});
it('centres icons and marks at their point', () => {
  expect(iconAt(paneIcons.flag, 50, 40, 'sm')).toContain('x="41" y="31"');
  expect(markAt('ok', 50, 40, 'md')).toContain('x="38" y="28"');
});
