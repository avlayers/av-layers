import { expect, it } from 'vitest';
import {
  drawing,
  drawingParts,
  drawingText,
  escapeText,
  gradient,
  path,
  placed,
  plainText,
  rect,
  words
} from './svg.ts';

it('writes numbers as custom properties and words as data attributes', () => {
  expect(path('wave', 'M0 0', { strength: 0.12345, verdict: 'care', soft: true, live: false, note: null })).toBe(
    '<path class="wave" data-verdict="care" data-soft="" style="--strength:0.123;" d="M0 0"/>'
  );
  expect(rect('', { width: 5, height: -2 }, { fill: 'glow', clip: 'edge' })).toBe(
    '<rect fill="url(#glow)" clip-path="url(#edge)" x="0" y="0" width="5" height="0"/>'
  );
});
it('escapes text and data, and unescapes them', () => {
  const name = '<b>"A&B" &gt; C</b>';
  expect(escapeText(name)).toBe('&lt;b&gt;&quot;A&amp;B&quot; &amp;gt; C&lt;/b&gt;');
  expect(plainText(escapeText(name))).toBe(name);
  const svg = drawing('chart', { width: 10, height: 10, label: name }, words('axis', 1, 2, name, { hold: name }));
  expect(svg).not.toContain('<b>');
});
it('writes only the transforms that are needed', () => {
  expect(placed({ x: 1.26, y: 2 }, '')).toBe('<g transform="translate(1.3 2)"></g>');
  expect(placed({ turn: 90, scale: 0.5, side: -1 }, '')).toBe(
    '<g transform="translate(0 0) scale(-0.5 0.5) rotate(90)"></g>'
  );
});
it('draws a gradient from top to bottom, or between two points', () => {
  expect(gradient('a', [['top', 0]])).toContain('id="a" x1="0" x2="0" y1="0" y2="1"');
  expect(gradient('a', [['top', 0]], { x2: 40 })).toContain('gradientUnits="userSpaceOnUse" x1="0" x2="40"');
});

it('keeps classes, paths, keys and local references inside their attributes', () => {
  const text = 'A"><b> &amp;';
  const safe = 'A&quot;&gt;&lt;b&gt; &amp;amp;';
  const art = path(text, text, { [text]: true, 'x:1;y': 1, constructor: 'text', fill: 'a)&"b' });
  expect(art).toBe(`<path class="${safe}" data-constructor="text" fill="url(#a%29%26%22b)" d="${safe}"/>`);
  expect(gradient('a)&"b', [[text, 0]])).toContain('id="a)&amp;&quot;b"');
  const inside = drawing('', { width: 5, height: 5 }, art);
  expect(drawing('', { width: 10, height: 10, label: text }, inside)).toContain(`aria-label="${safe}">${inside}</svg>`);
});
it('writes the root of a drawing from its parts as drawing() writes it', () => {
  const label = 'A"><b> &amp;';
  const sheet = { x: 1.5, y: 2, width: 10, height: 9, view: [0, 0, 5, 5] as const, label };
  const data = { n: 1, on: true, off: false, v: 'a&b', fill: 'g' };
  const parts = drawingParts('c', sheet, '<g/>', data);
  expect(Object.keys(parts.attributes)).toEqual([
    'class',
    'data-on',
    'data-v',
    'fill',
    'style',
    'x',
    'y',
    'viewBox',
    'width',
    'height',
    'role',
    'aria-label'
  ]);
  expect(parts.attributes['aria-label']).toBe(label);
  expect(drawingText(parts)).toBe(drawing('c', sheet, '<g/>', data));
  expect(drawing('c', sheet, '<g/>', data)).toBe(
    '<svg class="c" data-on="" data-v="a&amp;b" fill="url(#g)" style="--n:1;" x="1.5" y="2" viewBox="0 0 5 5" width="10" height="9" role="img" aria-label="A&quot;&gt;&lt;b&gt; &amp;amp;"><g/></svg>'
  );
  expect(drawing('', { width: 4, height: 4 }, '')).toBe(
    '<svg viewBox="0 0 4 4" width="4" height="4" aria-hidden="true"></svg>'
  );
});
