import { describe, expect, it } from 'vitest';
import { withRecent } from './route-recent';

describe('withRecent', () => {
  it('puts the newest first with its time, drops repeats and keeps five', () => {
    expect(withRecent(['a', 'b 5', 'c'], 'b', 9)).toEqual(['b 9', 'a', 'c']);
    expect(withRecent(['a', 'b', 'c', 'd', 'e'], 'f', 1)).toEqual(['f 1', 'a', 'b', 'c', 'd']);
  });
});
