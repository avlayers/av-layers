import { expect, it, vi } from 'vitest';
import { createDayPreviews, type DayPreviewSource } from './day-previews';
import type { PreviewDraw } from '../../channels/overlay-state';

function canvas(width = 64, height = 36) {
  const context = { clearRect: vi.fn() };
  return { width: 0, height: 0, getContext: () => context, getBoundingClientRect: () => ({ width, height }), context } as unknown as HTMLCanvasElement & { context: { clearRect: ReturnType<typeof vi.fn> } };
}

function source(keys: (index: number) => string | null, state: PreviewDraw = 'ready') {
  return { draw: vi.fn(() => state), prefer: vi.fn(), key: vi.fn(keys) } satisfies DayPreviewSource;
}

it('skips a card whose ready picture has the same key, and redraws when the key changes', () => {
  let version = 'a';
  const from = source(index => `${index}|${version}`), previews = createDayPreviews(from, null), card = canvas(80, 45);
  expect(previews.paint(card, 3)).toBe('ready');
  expect(previews.paint(card, 3)).toBe('ready');
  expect(from.draw).toHaveBeenCalledTimes(1);
  expect(card.context.clearRect).toHaveBeenCalledTimes(1);
  version = 'b';
  previews.paint(card, 3);
  previews.paint(card, 4);
  expect(from.draw).toHaveBeenCalledTimes(3);
});

it('always draws without a key', () => {
  const unkeyed = source(() => null), card = canvas(), previews = createDayPreviews(unkeyed, null);
  previews.paint(card, 1); previews.paint(card, 1);
  expect(unkeyed.draw).toHaveBeenCalledTimes(2);
});

it('draws a pending card again', () => {
  const pending = source(() => 'same', 'pending'), card = canvas(), previews = createDayPreviews(pending, null);
  previews.paint(card, 1); previews.paint(card, 1);
  expect(pending.draw).toHaveBeenCalledTimes(2);
});

it('redraws after a resize, or after something else zeroed the canvas', () => {
  const keyed = source(() => 'same'), card = canvas(80, 45), previews = createDayPreviews(keyed, null);
  previews.paint(card, 1);
  (card as unknown as { getBoundingClientRect: () => { width: number; height: number } }).getBoundingClientRect = () => ({ width: 96, height: 54 });
  previews.paint(card, 1);
  card.width = 0;
  previews.paint(card, 1);
  expect(keyed.draw).toHaveBeenCalledTimes(3);
});

it('stores the key the source names after drawing', () => {
  let version = 1;
  const from = { draw: vi.fn(() => { version = 2; return 'ready' as const; }), prefer: vi.fn(), key: vi.fn(() => `v${version}`) };
  const card = canvas(80, 45), previews = createDayPreviews(from, null);
  previews.paint(card, 1); previews.paint(card, 1);
  expect(from.draw).toHaveBeenCalledTimes(1);
});

it('clears a card shown as a plain date', () => {
  const from = source(() => 'same'), card = canvas(80, 45), previews = createDayPreviews(from, null);
  previews.paint(card, 1);
  expect(previews.paint(card, -1)).toBe('unavailable');
  expect(card.context.clearRect).toHaveBeenCalledTimes(2);
  previews.paint(card, 1);
  expect(from.draw).toHaveBeenCalledTimes(2);
});
