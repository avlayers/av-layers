import { expect, it } from 'vitest';
import { drawing, escapeText, gradient, path, placed, plainText, rect, words } from './svg.ts';

it('writes numbers as custom properties and words as data attributes', () => {
  expect(path('wave', 'M0 0', { strength: 0.12345, verdict: 'care', soft: true, live: false, note: null })).toBe(
    '<path class="wave" data-verdict="care" data-soft="" style="--strength:0.123;" d="M0 0"/>'
  );
  expect(rect('', { width: 5, height: -2 }, { fill: 'glow', clip: 'edge' })).toBe(
    '<rect fill="url(#glow)" clip-path="url(#edge)" x="0" y="0" width="5" height="0"/>'
  );
});
it('escapes text and data, and gives them back', () => {
  const name = '<b>"A&B" &gt; C</b>';
  expect(escapeText(name)).toBe('&lt;b&gt;&quot;A&amp;B&quot; &amp;gt; C&lt;/b&gt;');
  expect(plainText(escapeText(name))).toBe(name);
  const svg = drawing('chart', { width: 10, height: 10, label: name }, words('axis', 1, 2, name, { hold: name }));
  expect(svg).not.toContain('<b>');
});
it('places a drawing with as few steps as it needs', () => {
  expect(placed({ x: 1.26, y: 2 }, '')).toBe('<g transform="translate(1.3 2)"></g>');
  expect(placed({ turn: 90, scale: 0.5, side: -1 }, '')).toBe(
    '<g transform="translate(0 0) scale(-0.5 0.5) rotate(90)"></g>'
  );
});
it('runs a gradient from top to bottom, or along a line of the paper', () => {
  expect(gradient('a', [['top', 0]])).toContain('id="a" x1="0" x2="0" y1="0" y2="1"');
  expect(gradient('a', [['top', 0]], { x2: 40 })).toContain('gradientUnits="userSpaceOnUse" x1="0" x2="40"');
});
