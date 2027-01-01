import { describe, expect, it } from 'vitest';
import { keepNoted, keepToasted } from './keep';

describe('iOS browser tab keep line', () => {
  it('shows over the sheet in an iOS browser tab while the device holds packs', () => {
    expect(keepNoted(true, 1)).toBe(true);
    expect(keepNoted(true, 0)).toBe(false);
    expect(keepNoted(false, 3)).toBe(false);
  });
  it('follows a download as a toast only when the device held no packs', () => {
    expect(keepToasted(true, 0)).toBe(true);
    expect(keepToasted(true, 1)).toBe(false);
    expect(keepToasted(false, 0)).toBe(false);
  });
});
