import { expect, it, vi } from 'vitest';
import { constrainedNetwork, meteredNetwork, onNetworkChange } from './network';

const nav = (connection: object) => ({ connection }) as unknown as Navigator;

it('waits for the pilot on a constrained or cellular link only', () => {
  expect(meteredNetwork(nav({ type: 'cellular' }))).toBe(true);
  expect(meteredNetwork(nav({ saveData: true }))).toBe(true);
  expect(meteredNetwork(nav({ type: 'wifi', effectiveType: '4g' }))).toBe(false);
  expect(meteredNetwork(nav({}))).toBe(false);
});

it('detects Save-Data and 2G connections as constrained', () => {
  expect(constrainedNetwork(nav({ saveData: true }))).toBe(true);
  expect(constrainedNetwork(nav({ effectiveType: '2g' }))).toBe(true);
  expect(constrainedNetwork(nav({ effectiveType: 'slow-2g' }))).toBe(true);
  expect(constrainedNetwork(nav({ effectiveType: '4g', saveData: false }))).toBe(false);
  expect(constrainedNetwork(nav({}))).toBe(false);
});

it('subscribes to and unsubscribes from navigator.connection change events', () => {
  const connection = new EventTarget();
  const listener = vi.fn();
  const unsubscribe = onNetworkChange(listener, nav(connection));
  connection.dispatchEvent(new Event('change'));
  expect(listener).toHaveBeenCalledTimes(1);
  unsubscribe();
  connection.dispatchEvent(new Event('change'));
  expect(listener).toHaveBeenCalledTimes(1);
  expect(() => onNetworkChange(listener, nav({}))()).not.toThrow();
});
