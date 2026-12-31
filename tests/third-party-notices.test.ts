import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import { bundledNotices } from '../scripts/licenses.js';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'av-notices-'));
  dirs.push(dir);
  return dir;
}

async function makeFixtureBuild(pkgJson: Record<string, unknown>, files: Record<string, string> = {}) {
  const dir = await makeTempDir();
  const pkgDir = join(dir, 'node_modules', String(pkgJson.name));
  await mkdir(pkgDir, { recursive: true });
  await writeFile(join(pkgDir, 'package.json'), JSON.stringify(pkgJson));
  await writeFile(join(pkgDir, 'index.js'), 'export const value = 42;\n');
  for (const [name, content] of Object.entries(files)) await writeFile(join(pkgDir, name), content);
  await writeFile(join(dir, 'entry.js'), `import { value } from '${String(pkgJson.name)}';\nconsole.log(value);\n`);
  return build({
    configFile: false,
    logLevel: 'silent',
    root: dir,
    plugins: [bundledNotices({ fileName: 'THIRD_PARTY_NOTICES.txt' })],
    build: { write: false, rollupOptions: { input: join(dir, 'entry.js') } }
  });
}

describe('bundledNotices', () => {
  it('emits licence texts for permissive packages and falls back to README licence sections', async () => {
    const built = await makeFixtureBuild(
      { name: 'readme-mit-pkg', version: '1.2.3', license: 'MIT' },
      { 'README.md': '# Demo\n\n## License (MIT)\n\nCopyright (c) 2026 Example Author\n\nPermission is hereby granted.\n' }
    );
    if (Array.isArray(built) || !('output' in built)) throw new Error('Expected in-memory bundle');
    const asset = built.output.find(item => item.type === 'asset' && item.fileName === 'THIRD_PARTY_NOTICES.txt');
    expect(asset?.type).toBe('asset');
    const text = asset?.type === 'asset' ? String(asset.source) : '';
    expect(text).toContain('1. Source adaptations');
    expect(text).toContain('2. Data and masks');
    expect(text).toContain('3. Bundled packages');
    expect(text).toContain('readme-mit-pkg@1.2.3 (MIT)');
    expect(text).toContain('Copyright (c) 2026 Example Author');
    expect(text).toContain('Permission is hereby granted.');
  });

  it('fails the build on a non-permissive licence', async () => {
    await expect(
      makeFixtureBuild(
        { name: 'copyleft-pkg', version: '1.0.0', license: 'GPL-3.0-only' },
        { LICENSE: 'GNU GENERAL PUBLIC LICENSE Version 3' }
      )
    ).rejects.toThrow(/copyleft-pkg.*GPL-3\.0-only|not allowed/i);
  });

  it('fails the build on an unknown or missing licence', async () => {
    await expect(
      makeFixtureBuild({ name: 'unlicensed-pkg', version: '1.0.0' }, { LICENSE: 'All rights reserved.' })
    ).rejects.toThrow(/unlicensed-pkg.*does not specify any license/i);
    await expect(
      makeFixtureBuild(
        { name: 'unknown-spdx-pkg', version: '1.0.0', license: 'SEE LICENSE IN CUSTOM.txt' },
        { LICENSE: 'Custom terms.' }
      )
    ).rejects.toThrow(/unknown-spdx-pkg|not allowed/i);
  });

  it('walks past nested type-only package.json files when falling back to README', async () => {
    const dir = await makeTempDir();
    const pkgDir = join(dir, 'node_modules', 'nested-esm-pkg');
    const esmDir = join(pkgDir, 'dist', 'esm');
    await mkdir(esmDir, { recursive: true });
    await writeFile(join(pkgDir, 'package.json'), JSON.stringify({ name: 'nested-esm-pkg', version: '2.0.0', license: 'MIT', main: './dist/esm/index.js' }));
    await writeFile(join(esmDir, 'package.json'), JSON.stringify({ type: 'module' }));
    await writeFile(join(esmDir, 'index.js'), 'export const value = 7;\n');
    await writeFile(join(pkgDir, 'README.md'), '# Nested\n\n## License\n\nCopyright (c) 2026 Nested Author\n');
    await writeFile(join(dir, 'entry.js'), "import { value } from 'nested-esm-pkg';\nconsole.log(value);\n");
    const built = await build({
      configFile: false,
      logLevel: 'silent',
      root: dir,
      plugins: [bundledNotices({ fileName: 'THIRD_PARTY_NOTICES.txt' })],
      build: { write: false, rollupOptions: { input: join(dir, 'entry.js') } }
    });
    if (Array.isArray(built) || !('output' in built)) throw new Error('Expected in-memory bundle');
    const asset = built.output.find(item => item.type === 'asset' && item.fileName === 'THIRD_PARTY_NOTICES.txt');
    const text = asset?.type === 'asset' ? String(asset.source) : '';
    expect(text).toContain('nested-esm-pkg@2.0.0 (MIT)');
    expect(text).toContain('Copyright (c) 2026 Nested Author');
  });

  it('fails the build when a permissive package ships no licence text', async () => {
    await expect(
      makeFixtureBuild({ name: 'no-text-pkg', version: '1.0.0', license: 'MIT' }, { 'README.md': '# No licence section\n' })
    ).rejects.toThrow('Missing licence text for no-text-pkg@1.0.0');
  });
});
