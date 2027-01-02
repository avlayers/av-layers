// @vitest-environment happy-dom
import { render, type ComponentChild } from 'preact';
import { expect, it } from 'vitest';
import { drawing, drawingParts, drawingText, words, type DrawingParts, type Hits } from '@av/sky/svg';
import { iconSizes, markSizes, type IconSize, type MarkSize } from '@av/tokens';
import { icons, type IconRef } from '@av/tokens/icons';
import { paneIcons } from '@av/tokens/pane-icons';
import { Icon, Mark } from './controls.tsx';
import { iconParts, markParts, type MarkKind } from './signs.ts';
import { Svg } from './svg.tsx';

it('keeps a labelled static image, then reuses only the matching button through repaint and reordering', () => {
  const label = 'A &amp; "<ridge>"';
  const size = { width: 60, height: 30 };
  const paint = (name: string) => drawingParts('', { ...size, label }, drawing('', size, words('', 10, 20, name)));
  const host = document.createElement('div');
  const draw = (text: string, hits: Hits) => render(<Svg of={paint(text)} hits={hits} />, host);
  draw(label, []);
  const root = host.querySelector('svg')!;
  expect(root.getAttribute('role')).toBe('img');
  expect(root.getAttribute('aria-label')).toBe(label);
  expect(root.querySelector('text')?.textContent).toBe(label);
  const hit = (key: string, x: number) => ({ act: 'zone:1' as const, label, key, box: { width: 20, height: 25, x } });
  draw(label, [hit('out', 0), hit('return', 40)]);
  const first = host.querySelector('rect')!;
  expect(root.getAttribute('role')).toBe('group');
  expect(first.getAttribute('aria-label')).toBe(label);
  expect(first.closest('[aria-hidden]')).toBeNull();
  draw('New', [hit('return', 0), hit('out', 35)]);
  expect(root.querySelector('text')?.textContent).toBe('New');
  expect(host.querySelectorAll('rect')[1]).toBe(first);
  expect(first.getAttribute('x')).toBe('35');
  draw('New', []);
  expect(root.getAttribute('role')).toBe('img');
  expect(root.querySelector('rect')).toBeNull();
  render(null, host);
});
it('renders every icon and mark from parts as the DOM parses their text', () => {
  const html = (node: ComponentChild) => {
    const host = document.createElement('div');
    render(node, host);
    const text = host.innerHTML;
    render(null, host);
    return text;
  };
  const read = (parts: DrawingParts) => {
    const page = document.createElement('div');
    page.innerHTML = drawingText(parts);
    return page.innerHTML;
  };
  const ids = [...Object.keys(icons), ...Object.values(paneIcons)] as IconRef[];
  for (const id of ids)
    for (const size of Object.keys(iconSizes) as IconSize[])
      for (const look of [{}, { bold: true }, { filled: true }])
        expect(html(<Icon id={id} size={size} {...look} />), id).toBe(read(iconParts(id, size, look)));
  const kinds: MarkKind[] = ['ok', 'care', 'no', 'unknown', 'wait'];
  const aloud = 'A"><b> &amp;';
  const looks = [false, true].flatMap(soft => [undefined, aloud].map(label => ({ soft, label })));
  for (const kind of kinds)
    for (const size of Object.keys(markSizes) as MarkSize[])
      for (const { soft, label } of looks) {
        const mark = html(<Mark kind={kind} size={size} soft={soft} label={label} />);
        expect(mark, kind).toBe(read(markParts(kind, size, { soft }, label)));
      }
  const host = document.createElement('div');
  render(<Mark kind="ok" label={aloud} />, host);
  expect(host.querySelector('svg')?.getAttribute('aria-label')).toBe(aloud);
  render(null, host);
});
