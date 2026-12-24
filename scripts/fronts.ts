/**
 * Both front ends in one site (docs/swap.md). `FRONT` answers at the site's address, the other one beside it under its own name; links, what the
 * phone remembers, launches, airspace and icons are the same files for both. The word below is the swap. Setting it back undoes it.
 */
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type Front = 'v1' | 'v2';
const FRONT: Front = 'v1';

const ROOT = fileURLToPath(new URL('..', import.meta.url)), SITE = join(ROOT, 'apps/preview/dist'), WEB = join(ROOT, 'apps/web/dist');
const has = (file: string): Promise<boolean> => readFile(file).then(() => true, () => false);

/** Every script and stylesheet a page can come to. Their names are hashes, so a file loads what its text names. @internal */
export async function reach(site: string, page: string): Promise<ReadonlySet<string>> {
  const all = (await readdir(join(site, 'assets'))).filter(name => /\.(?:js|css)$/.test(name)), out = new Set<string>(), open = [page];
  for (let file = open.pop(); file !== undefined; file = open.pop()) {
    const text = await readFile(join(site, file), 'utf8');
    for (const name of all) if (!out.has(`assets/${name}`) && text.includes(name)) { out.add(`assets/${name}`); open.push(`assets/${name}`); }
  }
  return out;
}

interface Joining {
  /** Builds v2; what it throws only stops the site while v2 is in front. */
  readonly buildWeb: () => Promise<unknown>;
  /** Writes the service worker for the page now in front. */
  readonly buildWorker?: (files: ReadonlySet<string>) => Promise<void>;
  readonly front?: Front;
  readonly site?: string;
  readonly web?: string;
}
/** Puts v2 into the built site of v1. With v1 in front not one byte of its files changes. */
export async function joinFronts({ buildWeb, buildWorker = workerFor(SITE), front = FRONT, site = SITE, web = WEB }: Joining): Promise<void> {
  try {
    await buildWeb();
    await mkdir(join(site, 'assets'), { recursive: true });
    for (const name of await readdir(join(web, 'assets'))) {
      const from = join(web, 'assets', name), to = join(site, 'assets', name);
      if (await has(to) && !(await readFile(to)).equals(await readFile(from))) throw new Error(`Both front ends have a file ${name}`);
      await copyFile(from, to);
    }
  } catch (error) {
    if (front === 'v2') throw error;
    console.warn(`::warning title=This deploy has no v2::${(error as Error).message}`);
    await rm(join(site, 'v2'), { recursive: true, force: true });
    return;
  }
  const place = async (from: string, to: string, move = false): Promise<void> => { await mkdir(dirname(to), { recursive: true }); await (move ? rename : copyFile)(from, to); };
  if (front === 'v1') { await place(join(web, 'index.html'), join(site, 'v2/index.html')); return; }
  await place(join(site, 'index.html'), join(site, 'v1/index.html'), true);
  await place(join(web, 'index.html'), join(site, 'index.html'));
  await buildWorker(new Set([...await reach(site, 'index.html'), ...await reach(site, 'launches.html')]));
}
const workerFor = (site: string) => async (files: ReadonlySet<string>): Promise<void> => {
  const { buildWorker } = await import('../apps/preview/vite.config.js');
  await buildWorker({ root: join(ROOT, 'apps/preview'), mode: 'production', envPrefix: ['VITE_', 'AV_API_BASE'] }, site, files);
};

/** `pnpm fronts [v1|v2]`: builds v2 and joins it to the v1 already built. A deploy runs it without a word; `pnpm build:site v2` shows the swap at home. */
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [front = FRONT] = process.argv.slice(2);
  if (front !== 'v1' && front !== 'v2') throw new Error('Say v1 or v2');
  await joinFronts({ front, buildWeb: async () => { if (spawnSync('pnpm', ['--filter', '@av/web', 'build'], { cwd: ROOT, stdio: 'inherit' }).status) throw new Error('v2 did not build'); } });
  console.log(`${front} is at /, ${front === 'v1' ? 'v2' : 'v1'} at /${front === 'v1' ? 'v2' : 'v1'}/`);
}
