import { expect, it, vi } from 'vitest';
import type { PopKind } from '../features/navigation/history-controller';
import { layerDepth, layerPop } from './layer-history';

function history(kind: PopKind = 'view') {
  return { holdLayer: vi.fn(), releaseLayer: vi.fn(), popped: vi.fn((handle: (kind: PopKind) => void) => handle(kind)) };
}

it('holds an entry only for a layer the pilot opened, and drops it when the last closes', () => {
  const test = history();
  let active = false;
  const depth = layerDepth(test as never, () => active);
  depth(1);
  expect(test.holdLayer).not.toHaveBeenCalled();
  active = true;
  depth(1);
  expect(test.holdLayer).toHaveBeenCalledOnce();
  depth(0);
  expect(test.releaseLayer).toHaveBeenCalledOnce();
});

it('holds for a layer that arrives after transient activation has lapsed (a slow sheet at one bar)', () => {
  vi.stubGlobal('navigator', { userActivation: { isActive: false, hasBeenActive: true } });
  try {
    const test = history();
    layerDepth(test as never)(1);
    expect(test.holdLayer).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});

it('closes the top layer on its pop, writes the URL onto the entry below, then holds again for a layer still open', () => {
  vi.stubGlobal('document', { activeElement: 'focus' });
  try {
    const calls: string[] = [];
    const test = history('layer');
    test.holdLayer.mockImplementation(() => calls.push('hold'));
    const popovers = { closeTop: vi.fn(() => { calls.push('close'); return true; }), depth: 1 };
    const ops = { writeUrl: vi.fn(() => { calls.push('write'); return false; }), applyHistory: vi.fn(async () => {}) };
    layerPop(test as never, popovers, ops)();
    expect(popovers.closeTop).toHaveBeenCalledWith('focus');
    expect(calls).toEqual(['close', 'write', 'hold']);
    expect(ops.applyHistory).not.toHaveBeenCalled();
    layerPop(history('swallow') as never, { ...popovers, depth: 0 }, ops)();
    expect(calls).toEqual(['close', 'write', 'hold', 'write']);
    layerPop(history('view') as never, popovers, ops)();
    expect(ops.applyHistory).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});
