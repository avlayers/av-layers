import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** A local API Worker and preview dev server serving the synthetic offline fixture. */
interface FixtureStack {
  readonly baseUrl: string;
  readonly apiUrl: string;
  /** The served production build, for a `built` stack. */
  readonly outDir?: string;
  close(): Promise<void>;
}

interface FixtureData {
  readonly root: string;
  readonly persistTo: string;
  readonly model: string;
  readonly buildId: string;
  readonly frames: readonly { readonly id: string; readonly validTime: string }[];
  /** Epoch ms the fixture's cycle was generated from. */
  readonly now: number;
  /** Entry point with the product of the fixture, relative to `apps/api/test`; `fixture-worker.ts` by default. */
  readonly worker?: string;
  dispose(): Promise<void>;
}

interface PrepareFixtureOptions {
  readonly frameHours?: readonly number[];
}

/** Disposable sites use Vite's fast minifier. verify:static and verify:alps measure the shipping Terser builds. */
export const FIXTURE_BUILD_ARGS = ['--mode', 'fixture', '--minify', 'esbuild', '--sourcemap', 'false'] as const;

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

export async function freePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.once('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      server.close(err => err ? rejectPort(err) : resolvePort(port));
    });
  });
}

export async function waitForHttp(url: string, deadlineMs: number): Promise<void> {
  while (Date.now() < deadlineMs) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(500) });
      await response.body?.cancel();
      if (response.ok) return;
    } catch { /* Server still booting. */ }
    await new Promise(resolveWait => setTimeout(resolveWait, 100));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

/** Generate and seed the offline fixture once, so several stacks can serve identical data. */
export async function prepareFixtureData(options: PrepareFixtureOptions = {}): Promise<FixtureData> {
  const tempRoot = await mkdtemp(join(tmpdir(), 'av-fixture-'));
  const [{ OFFLINE_PRODUCT }, { generateOfflineFixture }, { seedLocalBuild }] = await Promise.all([
    import('@av/contracts/fixture-product'),
    import('./dev-fixture.js'),
    import('./sample-preview.js')
  ]);
  const product = options.frameHours ? { ...OFFLINE_PRODUCT, frameHours: [...options.frameHours] } : OFFLINE_PRODUCT;
  const now = Date.now();
  const manifestPath = await generateOfflineFixture(join(tempRoot, 'output'), now, options.frameHours);
  const seeded = await seedLocalBuild({ manifestPath, persistTo: join(tempRoot, 'state'), fixture: true, trustedProduct: product });
  return {
    root: tempRoot,
    persistTo: seeded.persistTo,
    model: seeded.manifest.model,
    buildId: seeded.manifest.buildId,
    frames: seeded.manifest.frames.map(({ id, validTime }) => ({ id, validTime })),
    now,
    dispose: () => rm(tempRoot, { recursive: true, force: true })
  };
}

/**
 * Start the API and preview from `repoRoot` (default: this checkout) against seeded fixture data.
 * `built` serves a production build through `vite preview`, so the service worker runs.
 * Pass `offlineFixture = false` to keep basemap, 3D terrain, Snowglobe, and XC controls active (with external hosts stubbed).
 */
export async function startFixtureStack(
  data: FixtureData, repoRoot = REPO_ROOT, built = false, offlineFixture = true,
  buildAlongside?: (apiUrl: string) => Promise<void>
): Promise<FixtureStack> {
  const children: ChildProcess[] = [];
  const terminate = (signal: NodeJS.Signals) => {
    for (const child of children) {
      try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signal); else child.kill(signal); }
      catch { child.kill(signal); }
    }
  };
  const close = async () => {
    terminate('SIGTERM');
    const force = setTimeout(() => terminate('SIGKILL'), 3_000).unref();
    await Promise.allSettled(children.map(child => new Promise<void>(done => {
      if (child.exitCode !== null || child.signalCode !== null) { done(); return; }
      child.once('close', () => done());
    })));
    clearTimeout(force);
  };
  try {
    const apiPort = await freePort();
    const apiDir = join(repoRoot, 'apps', 'api'), previewDir = join(repoRoot, 'apps', 'preview');
    const wranglerJs = join(repoRoot, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
    children.push(spawn(process.execPath, [
      wranglerJs, 'dev', join(apiDir, 'test', data.worker ?? 'fixture-worker.ts'), '--config', join(apiDir, 'wrangler.json'),
      '--local', '--var', 'AV_LOCAL_DEVELOPMENT:true',
      '--ip', '127.0.0.1', '--port', String(apiPort), '--persist-to', data.persistTo, '--log-level', 'error', '--show-interactive-dev-session=false'
    ], { cwd: apiDir, stdio: 'inherit', detached: process.platform !== 'win32' }));
    const viteJs = join(previewDir, 'node_modules', 'vite', 'bin', 'vite.js'), outDir = join(data.root, 'preview-dist');
    const vite = { cwd: previewDir, stdio: 'inherit' as const, detached: process.platform !== 'win32',
      env: { ...process.env, AV_API_BASE: `http://127.0.0.1:${apiPort}`, VITE_MODEL: data.model, VITE_OFFLINE_FIXTURE: String(offlineFixture), VITE_BUILD_REVISION: 'smoke' } };
    if (built) {
      const args = [viteJs, 'build', '--outDir', outDir, ...FIXTURE_BUILD_ARGS, '--logLevel', 'error'];
      /* The two apps build in separate directories against one API. Drain both before handling a failure. */
      const [preview, other] = await Promise.allSettled([
        new Promise<number | null>((done, fail) => spawn(process.execPath, args, vite)
          .once('error', fail).once('close', done)),
        buildAlongside?.(vite.env.AV_API_BASE)
      ]);
      if (preview.status === 'rejected') throw preview.reason;
      if (preview.value !== 0) throw new Error(`Preview build failed with exit code ${preview.value}`);
      if (other.status === 'rejected') throw other.reason;
    }
    /* chosen after the build: by then another program can use an earlier one */
    const webPort = await freePort();
    children.push(spawn(process.execPath, [viteJs, ...(built ? ['preview', '--outDir', outDir] : []), '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], vite));
    const deadline = Date.now() + 30_000;
    await Promise.all([
      waitForHttp(`http://127.0.0.1:${apiPort}/healthz`, deadline),
      waitForHttp(`http://127.0.0.1:${webPort}/`, deadline)
    ]);
    return { baseUrl: `http://127.0.0.1:${webPort}`, apiUrl: `http://127.0.0.1:${apiPort}`, ...(built ? { outDir } : {}), close };
  } catch (error) {
    await close();
    throw error;
  }
}
