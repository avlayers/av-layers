import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { onSettle } from './settle';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function camera() {
  const handlers = new Map<string, () => void>();
  const at = { west: 0, zoom: 6 };
  const map = {
    on: (event: string, handler: () => void) => { handlers.set(event, handler); },
    off: (event: string) => { handlers.delete(event); },
    getZoom: () => at.zoom,
    getBounds: () => ({ getWest: () => at.west, getEast: () => at.west + 10, getSouth: () => 0, getNorth: () => 10 })
  };
  return { map: map as never, at, fire: (event: string) => handlers.get(event)?.(), handlers };
}

it('settles when a moving camera pauses, and again on moveend', () => {
  const c = camera(), settled = vi.fn();
  onSettle(c.map, settled);
  c.fire('movestart');
  c.at.west = 3; vi.advanceTimersByTime(100);
  expect(settled).not.toHaveBeenCalled();
  c.at.west = 3.1; vi.advanceTimersByTime(100);
  expect(settled).toHaveBeenCalledOnce();
  // A held drag is one pause; moving on and pausing again is another.
  vi.advanceTimersByTime(300);
  expect(settled).toHaveBeenCalledOnce();
  c.at.west = 6; vi.advanceTimersByTime(100);
  vi.advanceTimersByTime(100);
  expect(settled).toHaveBeenCalledTimes(2);
  c.fire('moveend');
  expect(settled).toHaveBeenCalledTimes(3);
  vi.advanceTimersByTime(500);
  expect(settled).toHaveBeenCalledTimes(3);
});

it('waits for moveend through a zoom', () => {
  const c = camera(), settled = vi.fn();
  onSettle(c.map, settled);
  c.fire('movestart');
  c.at.zoom = 6.01; vi.advanceTimersByTime(100);
  c.at.zoom = 6.02; vi.advanceTimersByTime(100);
  expect(settled).not.toHaveBeenCalled();
  c.fire('moveend');
  expect(settled).toHaveBeenCalledOnce();
});

it('stops listening once unsubscribed', () => {
  const c = camera(), settled = vi.fn();
  const off = onSettle(c.map, settled);
  c.fire('movestart'); off();
  vi.advanceTimersByTime(500);
  expect(settled).not.toHaveBeenCalled();
  expect(c.handlers.size).toBe(0);
});
