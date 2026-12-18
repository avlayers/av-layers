import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../', import.meta.url));
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// "(EDL-1.0 OR EPL-1.0)" and "BlueOak-1.0.0 (https://…)" compare as their bare SPDX expression.
const spdx = (license: string) => license.replace(/\s+\(https?:\/\/\S+\)$/, '').replace(/^\((.*)\)$/, '$1').trim();

describe('THIRD_PARTY_NOTICES.txt', () => {
  it('records every external workspace runtime dependency at its resolved major version and installed licence', () => {
    const notices = readFileSync(`${root}THIRD_PARTY_NOTICES.txt`, 'utf8');
    const lockfile = readFileSync(`${root}pnpm-lock.yaml`, 'utf8');
    const store = readdirSync(`${root}node_modules/.pnpm`);
    const manifests = [
      'package.json',
      ...readdirSync(`${root}apps`).map(name => `apps/${name}/package.json`),
      ...readdirSync(`${root}packages`).map(name => `packages/${name}/package.json`)
    ];
    const runtimeDeps = new Set<string>();
    for (const rel of manifests) {
      const pkg = JSON.parse(readFileSync(`${root}${rel}`, 'utf8')) as { dependencies?: Record<string, string> };
      for (const name of Object.keys(pkg.dependencies ?? {})) if (!name.startsWith('@av/')) runtimeDeps.add(name);
    }

    for (const dep of [...runtimeDeps].sort()) {
      expect(notices, `Missing notice for runtime dependency ${dep}`).toMatch(new RegExp(`(?:^|\\s)${escape(dep)}\\s+\\d+\\.`, 'm'));
    }

    // Section 3 names majors so Dependabot patch and minor bumps pass; a major bump or licence change needs a notices edit.
    const section3 = /3\. Pinned dependency licenses([\s\S]*?)4\. Data and masks/.exec(notices)?.[1] ?? '';
    const offFormat = [...section3.matchAll(/^ {2}(\S+)\s+(\S+)/gm)].filter(([, name = '', version = '']) => !name.includes('*') && !/^\d+\.x$/.test(version));
    expect(offFormat.map(([row]) => row), 'Section 3 rows name a major as "N.x"; any other form skips the licence check').toEqual([]);
    const entryRe = /^ {2}(@?[a-z0-9._/-]+)\s+(\d+)\.x\s+(\S.*)$/gim;
    let match: RegExpExecArray | null;
    let checked = 0;
    while ((match = entryRe.exec(section3)) !== null) {
      const [, pkgName = '', major = '', license = ''] = match;
      checked++;
      const versions = [...lockfile.matchAll(new RegExp(`^ {2}['"]?${escape(pkgName)}@(${major}\\.\\d+\\.\\d+(?:-[a-z0-9.]+)?)['":]`, 'gm'))].map(m => m[1]);
      expect(versions, `THIRD_PARTY_NOTICES.txt lists ${pkgName} ${major}.x, which is not resolved in pnpm-lock.yaml`).not.toHaveLength(0);
      for (const version of versions) {
        const prefix = `${pkgName.replace('/', '+')}@${version}`;
        const dir = store.find(entry => entry === prefix || entry.startsWith(`${prefix}_`));
        expect(dir, `${pkgName}@${version} is not installed`).toBeDefined();
        const installed = JSON.parse(readFileSync(`${root}node_modules/.pnpm/${dir}/node_modules/${pkgName}/package.json`, 'utf8')) as { license?: string };
        expect(spdx(installed.license ?? ''), `${pkgName}@${version} licence differs from THIRD_PARTY_NOTICES.txt`).toBe(spdx(license));
      }
    }
    expect(checked).toBeGreaterThan(25);
  });
});
