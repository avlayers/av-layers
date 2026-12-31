import { expect, it, vi } from 'vitest';

const deck = vi.hoisted(() => ({ created: 0, before: undefined as ((ctx: { gl: unknown }) => void) | undefined, layers: [] as unknown[][] }));
vi.mock('@deck.gl/maplibre', () => ({ MapLibreOverlay: class { constructor(props: { onBeforeRender: typeof deck.before }) { deck.created++; deck.before = props.onBeforeRender; } setProps(props: { layers: unknown[] }) { deck.layers.push(props.layers); } finalize() {} } }));

import { mapDeck } from './map-deck';

it('shares one overlay between the lift map and the wind, lift layers first', () => {
  const map = { addControl: vi.fn(), removeControl: vi.fn(), hasControl: () => true };
  const host = mapDeck(map as never);
  expect(mapDeck(map as never)).toBe(host);
  expect(host.attach('wind')).toBe(true);
  expect(host.attach('lift')).toBe(true);
  expect(deck.created).toBe(1);
  expect(host.interleaved).toBe(true);
  host.setLayers('wind', ['w'] as never);
  host.setLayers('lift', ['l'] as never);
  expect(deck.layers.at(-1)).toEqual(['l', 'w']);
  host.detach('lift');
  expect(deck.layers.at(-1)).toEqual(['w']);
  expect(map.removeControl).not.toHaveBeenCalled();
  host.detach('wind');
  expect(map.removeControl).toHaveBeenCalledTimes(1);
  expect(host.mounted).toBe(false);
});

it('resets a stale tile binding only in the shared context', () => {
  for (const shared of [true, false]) {
    const addControl = vi.fn();
    if (!shared) addControl.mockImplementationOnce(() => { throw new Error('no shared context'); });
    const host = mapDeck({ addControl, hasControl: () => true, removeControl: vi.fn() } as never);
    expect(host.attach('wind')).toBe(true);
    const gl = { bindBuffer: vi.fn(), ARRAY_BUFFER: 0x8892 };
    deck.before!({ gl });
    if (shared) expect(gl.bindBuffer).toHaveBeenCalledExactlyOnceWith(gl.ARRAY_BUFFER, null);
    else expect(gl.bindBuffer).not.toHaveBeenCalled();
    host.detach('wind');
  }
});

it('stays unmounted and ignores layer pushes or restores after WebGL context loss', () => {
  const handlers = new Map<string, Set<() => void>>();
  const map = {
    addControl: vi.fn(), removeControl: vi.fn(), hasControl: () => true,
    on: (name: string, listener: () => void) => { const set = handlers.get(name) ?? new Set(); set.add(listener); handlers.set(name, set); }
  };
  const host = mapDeck(map as never);
  const rendered = vi.fn();
  host.onAfterRender(rendered);
  expect(host.attach('wind')).toBe(true);
  expect(host.attach('lift')).toBe(true);
  expect(host.mounted).toBe(true);
  const pushedBefore = deck.layers.length;

  for (const listener of handlers.get('webglcontextlost') ?? []) listener();
  expect(host.mounted).toBe(false);
  expect(rendered).toHaveBeenCalledWith(false);
  expect(host.restore()).toBe(false);
  expect(host.attach('lift')).toBe(false);
  host.setLayers('wind', ['w2'] as never);
  host.detach('lift');
  expect(deck.layers.length).toBe(pushedBefore);
});
