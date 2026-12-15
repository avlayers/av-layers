import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../', import.meta.url));

describe('THIRD_PARTY_NOTICES.txt', () => {
  it('records every external workspace runtime dependency and drops retired ones', () => {
    const notices = readFileSync(`${root}THIRD_PARTY_NOTICES.txt`, 'utf8');
    const manifests = [
      'package.json',
      ...readdirSync(`${root}apps`).map(name => `apps/${name}/package.json`),
      ...readdirSync(`${root}packages`).map(name => `packages/${name}/package.json`)
    ];
    const runtimeDeps = new Set<string>();
    const allDeps = new Set<string>();
    for (const rel of manifests) {
      const pkg = JSON.parse(readFileSync(`${root}${rel}`, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      for (const name of Object.keys(pkg.dependencies ?? {})) {
        if (!name.startsWith('@av/')) {
          runtimeDeps.add(name);
          allDeps.add(name);
        }
      }
      for (const name of Object.keys(pkg.devDependencies ?? {})) {
        if (!name.startsWith('@av/')) allDeps.add(name);
      }
    }

    for (const dep of [...runtimeDeps].sort()) {
      const escaped = dep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      expect(notices, `Missing notice for runtime dependency ${dep}`).toMatch(new RegExp(`(?:^|\\s)${escaped}\\s+\\d+\\.`, 'm'));
    }

    expect(allDeps.has('@hono/zod-openapi')).toBe(false);
    expect(notices).not.toContain('@hono/zod-openapi');
  });
});
