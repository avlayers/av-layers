import { describe, expect, it } from 'vitest';
import { PRODUCER_GROUPS, PRODUCER_SOURCE_PATHS } from '../../batch/src/identity.js';

describe('archive workspace producer-hash isolation', () => {
  it('excludes apps/archive from producer source paths and science/adapter hash groups', () => {
    expect((PRODUCER_SOURCE_PATHS as readonly string[]).includes('apps/archive')).toBe(false);
    const allGroupDirs = Object.values(PRODUCER_GROUPS).flatMap(group => [...group.directories]);
    expect(allGroupDirs.some(dir => dir.startsWith('apps/archive'))).toBe(false);
  });
});
