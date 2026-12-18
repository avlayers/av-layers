import { expect, it, vi } from 'vitest';
import { constrainedNetwork } from './connection';
import { autoDownload, canDetectWifi, meteredNetwork, onNetworkChange } from './network';

const nav = (connection: object) => ({ connection }) as unknown as Navigator;

it('only trusts an explicit Wi-Fi type by default, and honours manual and constrained links', () => {
  for (const link of [{}, { type: 'cellular' }, { effectiveType: '4g' }]) {
    expect(autoDownload('wifi', nav(link))).toBe(false);
    expect(autoDownload('any', nav(link))).toBe(true);
  }
  const wifi = nav({ type: 'wifi' });
  expect(autoDownload('wifi', wifi)).toBe(true);
  expect(autoDownload('manual', wifi)).toBe(false);
  for (const link of [{ saveData: true }, { effectiveType: '2g' }]) expect(autoDownload('any', nav(link))).toBe(false);
  expect(autoDownload('any', { onLine: false } as Navigator)).toBe(false);
});

it('reports Wi-Fi detection only when navigator.connection.type is a known link type', () => {
  expect(canDetectWifi(undefined)).toBe(false);
  expect(canDetectWifi({} as Navigator)).toBe(false);
  expect(canDetectWifi(nav({}))).toBe(false);
  expect(canDetectWifi(nav({ effectiveType: '4g' }))).toBe(false);
  expect(canDetectWifi(nav({ type: '' }))).toBe(false);
  expect(canDetectWifi(nav({ type: 'unknown' }))).toBe(false);
  expect(canDetectWifi(nav({ type: 'none' }))).toBe(true);
  expect(canDetectWifi(nav({ type: 'wifi' }))).toBe(true);
  expect(canDetectWifi(nav({ type: 'cellular' }))).toBe(true);
});

it('detects Save-Data and 2G connections as constrained', () => {
  expect(constrainedNetwork(nav({ saveData: true }))).toBe(true);
  expect(constrainedNetwork(nav({ effectiveType: '2g' }))).toBe(true);
  expect(constrainedNetwork(nav({ effectiveType: 'slow-2g' }))).toBe(true);
  expect(constrainedNetwork(nav({ effectiveType: '4g', saveData: false }))).toBe(false);
  expect(constrainedNetwork(nav({}))).toBe(false);
});

it('treats unreported, unknown, cellular, and constrained links as metered', () => {
  expect(meteredNetwork(undefined)).toBe(true);
  expect(meteredNetwork({} as Navigator)).toBe(true);
  for (const link of [{}, { effectiveType: '4g' }, { type: 'unknown' }, { type: 'cellular' }, { type: 'wifi', saveData: true }, { type: 'wifi', effectiveType: '2g' }, { type: 'wifi', effectiveType: 'slow-2g' }]) {
    expect(meteredNetwork(nav(link))).toBe(true);
  }
  expect(meteredNetwork(nav({ type: 'wifi' }))).toBe(false);
  expect(meteredNetwork(nav({ type: 'wifi', effectiveType: '4g', saveData: false }))).toBe(false);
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
