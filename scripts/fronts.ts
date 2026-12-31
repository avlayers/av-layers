/**
 * Joins v1 (apps/preview) and v2 (apps/web) into one site (docs/swap.md). `FRONT` is served at `/` and the other one at `/v1/` or `/v2/`. Launches,
 * airspace, icons and `_headers` are shared. `versions.json` lists the versions for the switch in their settings.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkerOptions } from '../apps/preview/vite.config.js';
import { ON_OPEN } from './browser-bundle.js';
import { VERSIONS_FILE, type AppVersion } from '../packages/versions/src/index.js';

type Front = 'v1' | 'v2';
/** @internal */
export const FRONT = 'v1' as Front;

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SITE = join(ROOT, 'apps/preview/dist');
const WEB_APP = join(ROOT, 'apps/web');
const WEB = join(WEB_APP, 'dist');
const VITE = join(WEB_APP, 'node_modules/vite/bin/vite.js');
const exists = (file: string): Promise<boolean> =>
  readFile(file).then(
    () => true,
    () => false
  );

/** All files in `assets` that a page can load, less the 3D view (`ON_OPEN`). Their names contain hashes, so a file loads those that its text contains. @internal */
export async function assetsOf(site: string, page: string): Promise<ReadonlySet<string>> {
  const names = (await readdir(join(site, 'assets'))).filter(
    name => !name.endsWith('.map') && !name.startsWith(ON_OPEN)
  );
  const found = new Set<string>();
  const unread = [page];
  for (let file = unread.pop(); file !== undefined; file = unread.pop()) {
    const text = await readFile(join(site, file), 'utf8');
    for (const name of names)
      if (!found.has(`assets/${name}`) && text.includes(name)) {
        found.add(`assets/${name}`);
        unread.push(`assets/${name}`);
      }
  }
  return found;
}

/** Installed from `/v2/`, v2 is a separate app. The shared manifest is for the app at `/`. */
const V2_MANIFEST = { id: '/v2/', name: 'Windmark v2', short_name: 'Windmark v2', start_url: '/v2/', scope: '/v2/' };
const MANIFEST = 'href="/manifest.webmanifest"';
/** The page for `/v2/`, with its own manifest. */
function pageForV2(page: string): string {
  if (!page.includes(MANIFEST)) throw new Error(`The page of v2 has no ${MANIFEST}`);
  return page.replace(MANIFEST, 'href="/v2/manifest.webmanifest"');
}
/** Oldest first. */
const versionsWith = (front: Front): readonly AppVersion[] =>
  (['v1', 'v2'] as const).map(name => ({ name, path: name === front ? '/' : `/${name}/` }));

/** Files that `/v2/` needs offline when v2 is at `/`. */
const V2_PAGES = ['v2/index.html', 'v2/manifest.webmanifest'] as const;
/** Shared classic script that offers Reload when the entry module fails to load. */
const BOOT_SCRIPT = 'boot-error.js';
/** Bundled package notices for v2, kept outside `assets/` so neither precache list pulls it in. */
const V2_NOTICES = 'v2/THIRD_PARTY_NOTICES.txt';

interface Joining {
  /** Builds v2. */
  readonly buildWeb?: () => Promise<unknown>;
  /** Writes the service worker for the pages at `/`, `/launches`, and `/v2/`. */
  readonly buildWorker?: (files: ReadonlySet<string>, options?: WorkerOptions) => Promise<void>;
  readonly front?: Front;
  readonly site?: string;
  readonly web?: string;
}
async function copyAssets(web: string, site: string): Promise<void> {
  await mkdir(join(site, 'assets'), { recursive: true });
  for (const name of await readdir(join(web, 'assets'))) {
    const from = join(web, 'assets', name);
    const to = join(site, 'assets', name);
    if ((await exists(to)) && !(await readFile(to)).equals(await readFile(from)))
      throw new Error(`Both front ends have a file ${name}`);
    await copyFile(from, to);
  }
}
/** `/v2/` stays after the swap, for earlier links and installed apps. */
async function writeV2(web: string, site: string): Promise<void> {
  const page = pageForV2(await readFile(join(web, 'index.html'), 'utf8'));
  const shared = JSON.parse(await readFile(join(site, 'manifest.webmanifest'), 'utf8')) as object;
  await mkdir(join(site, 'v2'), { recursive: true });
  await writeFile(join(site, 'v2/index.html'), page);
  await writeFile(join(site, 'v2/manifest.webmanifest'), JSON.stringify({ ...shared, ...V2_MANIFEST }));
  await copyFile(join(web, V2_NOTICES), join(site, V2_NOTICES));
}
/** Sends links to an app that is not in this deploy to `/`. Cloudflare Pages keeps the query, so they open the same view. */
const redirectToFront = (site: string, missing: Front): Promise<void> =>
  appendFile(join(site, '_redirects'), `/${missing} / 302\n/${missing}/ / 302\n`);

/** Longest build of v2, ms. */
const BUILD_MS = 10 * 60_000;
/** Runs vite itself, because the time limit would stop only pnpm and not the build that pnpm runs. */
export const viteBuild = (args: readonly string[] = [], env: NodeJS.ProcessEnv = process.env) =>
  spawnSync(process.execPath, [VITE, 'build', ...args], { cwd: WEB_APP, stdio: 'inherit', env, timeout: BUILD_MS });
/** Fails if the build fails. One that is stopped has no status. */
export async function build(run: () => { readonly status: number | null } = viteBuild): Promise<void> {
  if (run().status !== 0) throw new Error('The build of v2 failed');
}

/** Fails unless the site is a finished build of v1 without v2. */
async function checkSite(site: string): Promise<void> {
  const isBuilt = await exists(join(site, 'index.html'));
  const redirects = isBuilt ? await readFile(join(site, '_redirects'), 'utf8') : '';
  if (!isBuilt || (await exists(join(site, 'v1/index.html'))) || /^\/v[12] /m.test(redirects))
    throw new Error('Not a new build of v1: build it again first');
}
/** Writes `/v2/precache.json` and returns its short revision hash. */
async function writeV2Precache(site: string): Promise<string> {
  const assets = [...(await assetsOf(site, 'v2/index.html'))].sort();
  const urls = ['/v2/index.html', '/v2/manifest.webmanifest', `/${BOOT_SCRIPT}`, ...assets.map(file => `/${file}`)];
  const hash = createHash('sha256');
  for (const page of [...V2_PAGES, BOOT_SCRIPT]) hash.update(await readFile(join(site, page)));
  for (const file of assets) hash.update(file).update('\n');
  const revision = hash.digest('hex').slice(0, 8);
  await writeFile(join(site, 'v2/precache.json'), JSON.stringify({ revision, urls }));
  return revision;
}
const frontAssets = async (site: string): Promise<ReadonlySet<string>> =>
  new Set([...(await assetsOf(site, 'index.html')), ...(await assetsOf(site, 'launches.html'))]);

/** Adds v2 to the built site of v1. With v1 in front an error in v2 leaves v2 out, and the result is false. */
export async function joinFronts({
  buildWeb = build,
  front = FRONT,
  site = SITE,
  buildWorker = workerFor(site),
  web = WEB
}: Joining): Promise<boolean> {
  await checkSite(site);
  if (front === 'v1') await redirectToFront(site, 'v1');
  let v2Revision: string | null = null;
  try {
    await buildWeb();
    await copyAssets(web, site);
    await writeV2(web, site);
    if (front === 'v1') v2Revision = await writeV2Precache(site);
  } catch (error) {
    if (front === 'v2') throw error;
    console.warn(`::warning title=Deploy without v2::${(error as Error).message}`);
    await rm(join(site, 'v2'), { recursive: true, force: true });
    await redirectToFront(site, 'v2');
    await buildWorker(await frontAssets(site), { v2Revision: null });
    return false;
  }
  await writeFile(join(site, VERSIONS_FILE), JSON.stringify(versionsWith(front)));
  if (front === 'v1') {
    await buildWorker(await frontAssets(site), { v2Revision });
    return true;
  }
  await mkdir(join(site, 'v1'), { recursive: true });
  await rename(join(site, 'index.html'), join(site, 'v1/index.html'));
  await copyFile(join(web, 'index.html'), join(site, 'index.html'));
  await buildWorker(await frontAssets(site), { pages: V2_PAGES, v2Revision: null });
  return true;
}
const workerFor =
  (site: string) =>
  async (files: ReadonlySet<string>, options?: WorkerOptions): Promise<void> => {
    const { buildWorker } = await import('../apps/preview/vite.config.js');
    await buildWorker(
      { root: join(ROOT, 'apps/preview'), mode: 'production', envPrefix: ['VITE_', 'AV_API_BASE'] },
      site,
      files,
      options
    );
  };

/** Joins the apps and reports the result. deploy.yml reads `output` and opens an issue if v2 is missing. @internal */
export async function joinAndReport(joining: Joining, output = process.env.GITHUB_OUTPUT): Promise<void> {
  const { front = FRONT } = joining;
  const isJoined = await joinFronts(joining);
  const other = front === 'v1' ? 'v2' : 'v1';
  console.log(isJoined ? `${front} at /, ${other} at /${other}/` : 'v1 at /, without v2');
  if (!isJoined && output) await appendFile(output, 'v2_missing=true\n');
}
/** `pnpm fronts [v1|v2]`: builds v2 and joins it with the built v1. The default is `FRONT`; `pnpm build:site v2` tests the swap locally. */
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [front = FRONT] = process.argv.slice(2);
  if (front !== 'v1' && front !== 'v2') throw new Error('Usage: pnpm fronts [v1|v2]');
  await joinAndReport({ front });
}
