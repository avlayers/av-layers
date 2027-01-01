import { afterEach, describe, expect, it, vi } from 'vitest';
import { knowsWifi } from './net.ts';

const link = (type?: string) => vi.stubGlobal('navigator', { connection: type === undefined ? undefined : { type } });
afterEach(() => vi.unstubAllGlobals());

describe('knowsWifi', () => {
  it('knows the link only when the browser names it', () => {
    link('wifi');
    expect(knowsWifi()).toBe(true);
    link('cellular');
    expect(knowsWifi()).toBe(true);
    for (const type of [undefined, 'unknown', 'other']) {
      link(type);
      expect(knowsWifi()).toBe(false);
    }
  });
});
