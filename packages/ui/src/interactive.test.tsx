// @vitest-environment happy-dom
import { render } from 'preact';
import { expect, it } from 'vitest';
import { drawing, words, type Hits } from '@av/sky/svg';
import { Svg } from './svg.tsx';

it('keeps a labelled static image, then reuses only the matching button through repaint and reordering', () => {
  const label = 'A &amp; "<ridge>"';
  const size = { width: 60, height: 30 };
  const paint = (name: string) => drawing('', { ...size, label }, drawing('', size, words('', 10, 20, name)));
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
