import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../', import.meta.url));

describe('THIRD_PARTY_NOTICES.txt', () => {
  it('records every external workspace runtime dependency with its exact resolved lockfile version and drops retired ones', () => {
    const notices = readFileSync(`${root}THIRD_PARTY_NOTICES.txt`, 'utf8');
    const lockfile = readFileSync(`${root}pnpm-lock.yaml`, 'utf8');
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

    // Verify every non-wildcard pinned entry in Section 3 matches a resolved package@version in pnpm-lock.yaml.
    const section3 = /3\. Pinned dependency licenses([\s\S]*?)4\. Data and masks/.exec(notices)?.[1] ?? '';
    const entryRe = /^ {2}(@?[a-z0-9._/-]+)\s+(\d+\.\d+\.\d+(?:-[a-z0-9.]+)?)\s+\S/gim;
    let match: RegExpExecArray | null;
    let checked = 0;
    while ((match = entryRe.exec(section3)) !== null) {
      const [, pkgName, version] = match;
      if (!pkgName || !version || pkgName.includes('*')) continue;
      checked++;
      const escapedPkg = pkgName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escapedVer = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      expect(
        lockfile,
        `THIRD_PARTY_NOTICES.txt lists ${pkgName} ${version}, which is not resolved in pnpm-lock.yaml`
      ).toMatch(new RegExp(`['"]?${escapedPkg}@${escapedVer}(?:['":(]|$)`));
    }
    expect(checked).toBeGreaterThan(25);

    expect(allDeps.has('@hono/zod-openapi')).toBe(false);
    expect(notices).not.toContain('@hono/zod-openapi');
  });
});
