// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { emptyWebgl } from '../../test/webgl.ts';
import { Painter } from './painter.ts';

/** A canvas on a graphics card with some answers of its own; null for a device without one. */
function canvasOn(card: Record<string, unknown> | null): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const getContext = (kind: string) => (kind === 'webgl' && card ? emptyWebgl(canvas, card) : null);
  return Object.assign(canvas, { getContext });
}
it.each([
  ['has WebGL', {}, true],
  ['has none', null, false],
  ['cannot compile a shader', { getShaderParameter: () => false }, false],
  ['cannot link a program', { getProgramParameter: () => false }, false]
] as const)('starts only on a device that can draw: %s', (_name, card, starts) => {
  expect(Painter.start(canvasOn(card)) !== null).toBe(starts);
});
