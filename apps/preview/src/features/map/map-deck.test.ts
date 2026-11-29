import { expect, it, vi } from 'vitest';

const deck = vi.hoisted(() => ({ created: 0, layers: [] as unknown[][] }));
vi.mock('@deck.gl/maplibre', () => ({ MapLibreOverlay: class { constructor() { deck.created++; } setProps(props: { layers: unknown[] }) { deck.layers.push(props.layers); } finalize() {} } }));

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
