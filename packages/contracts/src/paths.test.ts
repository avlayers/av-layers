import { describe, expect, it } from 'vitest';
import { routePackPath, runPath } from './paths.js';

describe('route-pack paths', () => {
  const root = `https://api.test${runPath({ model: 'gfs', buildId: 'build-a' })}`;

  it('formats single-block version 2 route-pack paths with a literal comma', () => {
    expect(routePackPath(root, '90,45', 1)).toBe(`${root}/route-pack?block=90,45&day=1&version=2`);
    expect(routePackPath(root, [90, 45], 1)).toBe(`${root}/route-pack?block=90,45&day=1&version=2`);
  });
});
