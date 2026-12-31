/**
 * Emits third-party notices for bundled browser packages using `rollup-plugin-license`.
 * Expands `maplibre-gl` via its shipped source maps and rejects unlicensed or non-permissive packages.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import license, { type Dependency } from 'rollup-plugin-license';
import type { Plugin } from 'vite';

/** Permissive SPDX licences allowed in browser bundles. */
const ALLOWED_LICENSES =
  '(MIT OR ISC OR BSD-2-Clause OR BSD-3-Clause OR Apache-2.0 OR CC0-1.0 OR 0BSD OR Unlicense OR BlueOak-1.0.0 OR Zlib)';

const BASE_NOTICES = fileURLToPath(new URL('../THIRD_PARTY_NOTICES.txt', import.meta.url));
const MAPLIBRE_MAPS = ['dist/maplibre-gl.mjs.map', 'dist/maplibre-gl-worker.mjs.map'] as const;
const SEPARATOR = `\n\n${'='.repeat(72)}\n\n`;

/** github.com/takram-design-engineering/three-geospatial/blob/main/LICENSE */
const TAKRAM_MIT = `The MIT License (MIT)

Copyright (c) 2024 Shota Matsuda

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NON-INFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.`;
/** The atmosphere shaders of `@takram/three-atmosphere` port github.com/ebruneton/precomputed_atmospheric_scattering. */
const BRUNETON_BSD3 = `Copyright (c) 2017 Eric Bruneton
Copyright (c) 2008 INRIA
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:
1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holders nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF
THE POSSIBILITY OF SUCH DAMAGE.`;
/** Licence texts for packages that ship no LICENSE file, copied from upstream. */
const UPSTREAM_LICENCES: Readonly<Record<string, string>> = {
  '@takram/three-atmosphere': `${TAKRAM_MIT}\n\n${BRUNETON_BSD3}`,
  '@takram/three-clouds': TAKRAM_MIT,
  '@takram/three-geospatial': TAKRAM_MIT
};

/** Extracts external npm package names referenced in a source map's `sources` list. @internal */
export function packagesFromSourceMap(mapPath: string): readonly string[] {
  const { sources = [] } = JSON.parse(readFileSync(mapPath, 'utf8')) as { sources?: readonly string[] };
  const packages = new Set<string>();
  for (const source of sources) {
    const normalized = source.replaceAll('\\', '/');
    const idx = normalized.lastIndexOf('node_modules/');
    if (idx < 0) continue;
    const match = /^(@[^/]+\/[^/]+|[^/]+)\//.exec(normalized.slice(idx + 'node_modules/'.length));
    if (match?.[1] && !match[1].startsWith('@av/')) packages.add(match[1]);
  }
  return [...packages].sort();
}

function findPackageDir(pkgName: string, fromDir: string): string | null {
  const sibling = join(dirname(fromDir), pkgName);
  if (existsSync(join(sibling, 'package.json'))) return sibling;
  let dir = fromDir;
  while (true) {
    const candidate = join(dir, 'node_modules', pkgName);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function maplibreDirOf(moduleId: string): string | null {
  const normalized = moduleId.replaceAll('\\', '/').replace(/^\0/, '').split('?')[0] ?? '';
  return /(.*\/node_modules\/maplibre-gl)(?:\/|$)/.exec(normalized)?.[1] ?? null;
}

function recordPackageDir(moduleId: string, seenDirs: Set<string>, pkgDirs: Map<string, string>): void {
  const clean = moduleId.replace(/^\0/, '').split('?')[0] ?? '';
  if (!clean.includes('node_modules')) return;
  let dir = dirname(clean);
  while (dir.includes('node_modules')) {
    if (seenDirs.has(dir)) return;
    seenDirs.add(dir);
    const pkgPath = join(dir, 'package.json');
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: string; version?: string };
      if (pkg.name && pkg.version) {
        pkgDirs.set(`${pkg.name}@${pkg.version}`, dir);
        return;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}

function readmeLicenseText(pkgDir: string): string | null {
  const readme = readdirSync(pkgDir).find(name => /^readme(?:\.\w+)?$/i.test(name));
  if (!readme) return null;
  const content = readFileSync(join(pkgDir, readme), 'utf8');
  const match = /(?:^|\n)#{1,3}\s+licen[cs]e\b[^\n]*\n([\s\S]*?)(?=\n#{1,3}\s|$)/i.exec(content);
  return match?.[1]?.trim() || null;
}

function formatDependency(dep: Dependency, pkgDirs: ReadonlyMap<string, string>): string {
  const key = `${dep.name}@${dep.version}`;
  let text = dep.licenseText?.trim() || (UPSTREAM_LICENCES[dep.name ?? ''] ?? '');
  if (!text) {
    const dir = pkgDirs.get(key);
    if (dir) text = readmeLicenseText(dir) ?? '';
  }
  if (!text) throw new Error(`Missing licence text for ${key}`);
  const notice = dep.noticeText?.trim();
  return `${dep.name}@${dep.version} (${dep.license})\n\n${text}${notice ? `\n\n${notice}` : ''}`;
}

type HookFn = (...args: unknown[]) => unknown;
function hookOf(hook: unknown): HookFn {
  if (typeof hook === 'function') return hook as HookFn;
  if (hook && typeof hook === 'object' && 'handler' in hook && typeof hook.handler === 'function') {
    return hook.handler as HookFn;
  }
  throw new Error('Unexpected rollup-plugin-license hook shape');
}

interface BundledNoticesOptions {
  readonly fileName: string;
  readonly baseNotices?: string;
}

/** Vite plugin that validates bundled package licences and emits a combined notices file. @public (Vite config) */
export function bundledNotices({ fileName, baseNotices = BASE_NOTICES }: BundledNoticesOptions): Plugin {
  let inner: ReturnType<typeof license>;
  let collected: Dependency[] = [];
  let seenMaplibre = new Set<string>();
  let seenDirs = new Set<string>();
  let pkgDirs = new Map<string, string>();

  return {
    name: 'bundled-notices',
    apply: 'build',
    buildStart() {
      collected = [];
      seenMaplibre = new Set();
      seenDirs = new Set();
      pkgDirs = new Map();
      inner = license({
        sourcemap: false,
        thirdParty: {
          multipleVersions: true,
          allow: { test: ALLOWED_LICENSES, failOnUnlicensed: true, failOnViolation: true },
          output(deps) {
            collected = deps;
          }
        }
      });
    },
    renderChunk(code, chunk, outputOptions) {
      const runRender = hookOf(inner.renderChunk);
      runRender.call(this, code, chunk, outputOptions);
      for (const [id, mod] of Object.entries(chunk.modules)) {
        if (!mod.renderedLength) continue;
        recordPackageDir(id, seenDirs, pkgDirs);
        const mlDir = maplibreDirOf(id);
        if (!mlDir || seenMaplibre.has(mlDir)) continue;
        seenMaplibre.add(mlDir);
        const bundled = new Set<string>();
        for (const rel of MAPLIBRE_MAPS) {
          const mapPath = join(mlDir, rel);
          if (!existsSync(mapPath)) throw new Error(`Missing MapLibre source map at ${mapPath}`);
          for (const pkg of packagesFromSourceMap(mapPath)) bundled.add(pkg);
        }
        const synthetic: Record<string, { isAsset: false; renderedLength: 1 }> = {};
        for (const pkgName of bundled) {
          const dir = findPackageDir(pkgName, mlDir);
          if (!dir) throw new Error(`Cannot locate MapLibre bundled package ${pkgName}`);
          const pkgPath = join(dir, 'package.json');
          const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: string; version?: string };
          if (pkg.name && pkg.version) pkgDirs.set(`${pkg.name}@${pkg.version}`, dir);
          synthetic[pkgPath] = { isAsset: false, renderedLength: 1 };
        }
        runRender.call(this, '', { modules: synthetic }, outputOptions);
      }
      return null;
    },
    generateBundle() {
      hookOf(inner.generateBundle).call(this);
      const sorted = [...collected].sort((a, b) =>
        `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`)
      );
      const entries = sorted.map(dep => formatDependency(dep, pkgDirs));
      const base = readFileSync(baseNotices, 'utf8').trimEnd();
      const source = `${base}\n\n3. Bundled packages\n\n${entries.join(SEPARATOR)}\n`;
      this.emitFile({ type: 'asset', fileName, source });
    }
  };
}
