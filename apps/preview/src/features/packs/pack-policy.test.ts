import { afterEach, expect, it, vi } from 'vitest';
import { automatic } from './pack-policy';

const link = (connection: object, policy?: string, onLine?: boolean) => {
  vi.stubGlobal('navigator', { connection, onLine });
  vi.stubGlobal('localStorage', { getItem: (key: string) => (key === 'av.packs.network' ? policy ?? null : null), setItem() {} });
  return automatic();
};

afterEach(() => { vi.unstubAllGlobals(); });

it('only trusts an explicit Wi-Fi type by default, and honours manual and constrained links', () => {
  for (const connection of [{}, { type: 'cellular' }, { effectiveType: '4g' }]) {
    expect(link(connection)).toBe(false);
    expect(link(connection, 'any')).toBe(true);
  }
  expect(link({ type: 'wifi' })).toBe(true);
  expect(link({ type: 'wifi' }, 'manual')).toBe(false);
  for (const connection of [{ saveData: true }, { effectiveType: '2g' }]) expect(link(connection, 'any')).toBe(false);
  expect(link({}, 'any', false)).toBe(false);
});
