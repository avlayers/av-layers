/**
 * Offline areas in v2 on the site of `pnpm smoke:web`: download, offline use, Update, delete, stalls, areas shared with v1, v1's
 * follower packs, `/sw-off.json`, and deploys (docs/swap.md). Each check names the flow whose break turns it red.
 */
import { cp, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserContext, BrowserContextOptions, Page, Request, Route } from 'playwright';
import { KEEP_TEXT } from '../packages/feed/src/live/areas/follow.js';
import { RECENT_SITES_KEY, SAVED_PLACES_KEY } from '../packages/versions/src/index.js';
import { assetsOf } from './fronts.js';
import type { Tab } from './web-smoke.js';

/** What `pnpm smoke:web` lends these checks. */
interface AreasSite {
  readonly baseUrl: string;
  readonly doubleTapMs: number;
  readonly place: string;
  readonly v1: string;
  readonly v2: string;
  /** The front tree with v1 in front, whose `assets` hold v2's files too. */
  readonly v1Tree: string;
  /** The served site: a link to the deployed tree. */
  readonly site: string;
  /** The v2 build that the front trees were made from. */
  readonly web: string;
  readonly newDevice: (options?: BrowserContextOptions) => Promise<{ readonly context: BrowserContext }>;
  readonly openTab: (context: BrowserContext, path: string, ready: string) => Promise<Tab>;
  readonly onWifi: (context: BrowserContext) => Promise<void>;
  readonly installed: (context: BrowserContext) => Promise<void>;
  readonly deploy: (front: 'v1' | 'v2' | 'v1b') => Promise<void>;
  /** Builds the tree `v1b`, with v1 in front, from another v2 build. */
  readonly prepareOther: (web: string) => Promise<void>;
  readonly until: (isReached: () => boolean | Promise<boolean>) => Promise<void>;
  readonly updateWorker: (page: Page) => Promise<void>;
  /** Reloads until `ready` shows, as after a deploy. */
  readonly reloadUntil: (page: Page, ready: string) => Promise<number>;
  readonly check: (isOk: unknown, what: string) => void;
}

/* ---- pages ---- */
const tap = async (page: Page, act: string): Promise<void> => page.locator(`[data-act="${act}"]`).first().click();
async function openOffline(page: Page): Promise<void> {
  await tap(page, 'show:settings');
  await tap(page, 'show:offline');
  await page.locator('[data-act="frame"]').waitFor();
}
/** The acts of the area rows on the Offline page. */
const rowActs = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.line[data-size="tall"] [data-act]')].map(button => button.dataset.act!)
  );
const rows = (page: Page): Promise<number> => page.locator('.line[data-size="tall"]').count();
const wholeRows = async (page: Page): Promise<number> =>
  (await rowActs(page)).filter(act => act.startsWith('area-refresh:')).length;
/** Frames the view and presses Download once a size shows. */
async function keepView(page: Page, site: AreasSite): Promise<string> {
  await tap(page, 'frame');
  const size = page.locator('.sizer output');
  await site.until(async () => /\d+ MB/.test((await size.textContent()) ?? ''));
  const text = (await size.textContent())!;
  await tap(page, 'area-keep');
  return text;
}
interface Held {
  readonly id: string;
  readonly held: boolean;
  readonly points: number;
}
/** The packs in `av-packs`, or null without that database. */
const packsOf = (page: Page): Promise<Held[] | null> =>
  page.evaluate(async () => {
    if (!(await indexedDB.databases()).some(({ name }) => name === 'av-packs')) return null;
    const open = indexedDB.open('av-packs');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    type Row = { id: string; builds: { held: boolean }[]; points?: unknown[] };
    const all = await new Promise<Row[]>(resolve => {
      const request = db.transaction('packs').objectStore('packs').getAll();
      request.onsuccess = () => resolve(request.result as Row[]);
    });
    db.close();
    return all.map(({ id, builds, points }) => ({
      id,
      held: builds.length > 0 && builds.every(build => build.held),
      points: points?.length ?? 0
    }));
  });
const isControlled = (page: Page): Promise<boolean> => page.evaluate(() => !!navigator.serviceWorker.controller);
const registered = (page: Page): Promise<boolean> =>
  page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length > 0);
/** v1's own Download, of the view. */
async function keepInV1(page: Page): Promise<void> {
  await page.locator('#settings-open').click();
  await page.locator('#packs-button').click();
  await page.locator('.packs-size:not(:empty)').waitFor();
  await page.locator('.packs-download').click();
}
/** Mean opacity of the map's line sheet, which holds the offline shade, around a point given as fractions of its size. */
const shadeAt = (page: Page, fx: number, fy: number): Promise<number> =>
  page.evaluate(
    ([x, y]) => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-sheet="lines"]')!;
      /* no inner functions: the script's build names them with a helper the page lacks */
      const side = 16;
      const left = Math.round(x! * canvas.width - side / 2);
      const top = Math.round(y! * canvas.height - side / 2);
      const { data } = canvas.getContext('2d')!.getImageData(left, top, side, side);
      let sum = 0;
      for (let i = 3; i < data.length; i += 4) sum += data[i]!;
      return sum / (data.length / 4);
    },
    [fx, fy]
  );
/** An hour that the area holds: the smoke's run is nine hours old and holds its hours 8 to 33. */
const heldHour = (): string => new Date((Math.floor(Date.now() / 3_600_000) + 3) * 3_600_000).toISOString();
/** The v2 chunk of the offline engine, among v2's own files (v1 has the same words). */
async function engineChunk(tree: string): Promise<string> {
  const found: string[] = [];
  for (const file of await assetsOf(tree, 'v2/index.html'))
    if ((await readFile(join(tree, file), 'utf8')).includes(KEEP_TEXT)) found.push(file);
  if (found.length !== 1) throw new Error(`Expected one engine chunk of v2, found ${found.join(', ') || 'none'}`);
  return found[0]!;
}
/** A request of the page itself, not of its worker. */
const byPage = (request: Request): boolean => request.serviceWorker() === null && request.frame() !== null;
/** The feed asks the API for JSON; the packs' `ask` names no type. */
const byPacks = async (request: Request): Promise<boolean> => !(await request.allHeaders())['accept'];

/* ---- cases ---- */
/** Cases 1 to 5: a phone on a metered link, from no pack to a deleted area. */
async function checkMetered(site: AreasSite, engine: string): Promise<void> {
  const { check, until } = site;
  const { context } = await site.newDevice();
  const engineAsked: string[] = [];
  context.on('request', request => {
    if (byPage(request) && request.url().endsWith(engine)) engineAsked.push(request.url());
  });
  const { page, errors } = await site.openTab(context, `/v2/?${site.place}`, site.v2);
  await page.waitForTimeout(8000);
  check(
    !engineAsked.length && (await packsOf(page)) === null && !(await registered(page)),
    'a v2 page without areas loads no offline engine, opens no pack store and starts no worker'
  );

  await openOffline(page);
  const size = await keepView(page, site);
  await until(async () => (await isControlled(page)) && (await wholeRows(page)) === 1);
  check(true, `a first v2 download on a metered link starts the worker and saves the area (${size})`);

  /* offline, the map outside the area is shaded, and the area is not */
  await context.setOffline(true);
  /* the engine loads lazily: after the map settles, or when Offline opens */
  const engineResponse = page.waitForResponse(response => response.url().endsWith(engine));
  await page.goto(`${site.baseUrl}/v2/?${site.place.replace(/z=[\d.]+/, 'z=10')}&t=${heldHour()}`);
  await page.locator(site.v2).waitFor();
  await page.waitForTimeout(1500);
  /* beside the launch mark at the centre, which the same sheet draws */
  const [inside, outside] = [await shadeAt(page, 0.4, 0.5), await shadeAt(page, 0.04, 0.5)];
  await openOffline(page);
  await until(async () => (await wholeRows(page)) === 1);
  const served = (await engineResponse).fromServiceWorker();
  const chip = page.locator('.signal button');
  const status = (await chip.count()) ? ((await chip.getAttribute('aria-label')) ?? '') : '';
  await context.setOffline(false);
  check(
    served && !/not loaded/i.test(status) && outside > 60 && inside < outside / 4,
    `a reload without a network lists the area and shades only the map outside it (${inside.toFixed(0)} / ${outside.toFixed(0)})`
  );

  /* Update asks the catalog again, through the packs */
  let asked = false;
  const onRequest = async (request: Request): Promise<void> => {
    if (request.url().includes('/v1/catalog') && (await byPacks(request))) asked = true;
  };
  context.on('request', onRequest);
  const [refresh] = (await rowActs(page)).filter(act => act.startsWith('area-refresh:'));
  await tap(page, refresh!);
  /* Confirm Delete replaces Update under the finger. A fast refresh can finish within the double-tap guard. */
  await page.waitForTimeout(site.doubleTapMs);
  await until(async () => asked && (await wholeRows(page)) === 1);
  context.off('request', onRequest);
  check(true, 'Update checks the area again and keeps it');

  /* the trash asks first */
  const trash = page.locator('.line[data-size="tall"] button[aria-label="Delete"]');
  await trash.click();
  const drop = page.locator('[data-act^="area-drop:"]');
  await drop.waitFor();
  await page.locator('.line[data-size="tall"] button[aria-label="Keep"]').click();
  await drop.waitFor({ state: 'detached' });
  const kept = (await wholeRows(page)) === 1;
  await trash.click();
  await drop.click();
  await until(async () => (await rows(page)) === 0 && ((await packsOf(page)) ?? []).length === 0);
  check(kept, 'Delete asks first, Keep undoes it, and a second Delete removes the area');
  check(!errors.length, `no errors around v2's areas ${errors.join(' | ')}`);
  await context.close();
}
/** Cases 6 and 7: an estimate and a download that stall, and the ways out of them. */
async function checkStalls(site: AreasSite): Promise<void> {
  const { check, until } = site;
  const { context } = await site.newDevice();
  const { page } = await site.openTab(context, `/v2/?${site.place}`, site.v2);
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => (release = resolve));
  const hang = async (route: Route): Promise<void> => {
    await held;
    await route.fallback().catch(() => {});
  };
  /* the map has its catalog by now: only the estimate asks again */
  await context.route('**/v1/catalog*', hang);
  await openOffline(page);
  await tap(page, 'frame');
  const size = page.locator('.sizer output');
  await page.waitForTimeout(1500);
  const waits = !/MB/.test((await size.textContent()) ?? '') && (await page.locator('[data-act="area-keep"]').isEnabled());
  release();
  await until(async () => /\d+ MB/.test((await size.textContent()) ?? ''));
  await context.unroute('**/v1/catalog*', hang);
  check(waits, 'a stalled size leaves Download pressable, and the size shows once the network answers');

  /* the packs alone read the basemap past the zooms on screen */
  let releaseTiles: () => void = () => {};
  const tilesHeld = new Promise<void>(resolve => (releaseTiles = resolve));
  const deep = /\/(1[3-9])\/\d+\/\d+\.pbf/;
  const hangTiles = async (route: Route): Promise<void> => {
    await tilesHeld;
    await route.fallback().catch(() => {});
  };
  await context.route(deep, hangTiles);
  await tap(page, 'area-keep');
  await page.locator('[data-act="area-stop"]').waitFor();
  await tap(page, 'area-stop');
  await until(async () => (await rowActs(page)).includes('area-retry'));
  releaseTiles();
  await context.unroute(deep, hangTiles);
  await tap(page, 'area-retry');
  await until(async () => (await wholeRows(page)) === 1);
  check(true, 'Stop ends a stalled download, and Retry finishes it');
  await context.close();
}
/** Case 8: one device, a v1 tab and a v2 tab, on a metered link so that v2 syncs nothing itself. */
async function checkShared(site: AreasSite): Promise<void> {
  const { check, until } = site;
  const { context } = await site.newDevice();
  const v2 = await site.openTab(context, `/v2/?${site.place}`, site.v2);
  await openOffline(v2.page);
  const v1 = await site.openTab(context, `/?${site.place}`, site.v1);
  await keepInV1(v1.page);
  /* v1's worker claims this tab too, so the area turns whole here as it does there */
  await until(async () => (await wholeRows(v2.page)) === 1);
  check(true, 'an open v2 tab lists the area that v1 downloads, without a reload');
  await until(async () => ((await packsOf(v1.page)) ?? []).some(pack => pack.held));
  await v2.page.goto(`${site.baseUrl}/v2/?lat=47.2600&lon=11.8000&z=10.6`);
  await v2.page.locator(site.v2).waitFor();
  await openOffline(v2.page);
  await keepView(v2.page, site);
  await until(async () => (await wholeRows(v2.page)) === 2);
  await v1.page.reload();
  await v1.page.locator(site.v1).first().waitFor();
  await v1.page.locator('#settings-open').click();
  await v1.page.locator('#packs-button').click();
  await until(async () => (await v1.page.locator('.packs-count').textContent()) === '2');
  check(true, 'v1 lists the area that v2 downloaded beside its own');
  await context.close();
}
/** Case 9: v2's sync keeps the pack that v1 makes for a starred launch, with the Windgrams of the launches opened lately. */
async function checkFollowers(site: AreasSite): Promise<void> {
  const { check, until } = site;
  const { context } = await site.newDevice();
  await site.onWifi(context);
  /* Elfer starred, which v1 keeps on its own, and a launch opened lately inside Elfer's pack, before v1 opens */
  await context.addInitScript(
    ([starKey, star, recentKey, recent]) => {
      if (localStorage.getItem(starKey) !== null) return;
      localStorage.setItem(starKey, star);
      localStorage.setItem(recentKey, recent);
    },
    [
      SAVED_PLACES_KEY,
      JSON.stringify([{ name: 'Elfer', lat: 47.0986, lon: 11.35 }]),
      RECENT_SITES_KEY,
      JSON.stringify([{ name: 'Kreuzjoch', lat: 47.15, lon: 11.45 }])
    ] as const
  );
  const v1 = await site.openTab(context, `/?${site.place}`, site.v1);
  const follows = async (): Promise<Held | undefined> =>
    ((await packsOf(v1.page)) ?? []).find(pack => pack.id.startsWith('site:') && pack.held && pack.points >= 2);
  await until(async () => !!(await follows()));
  const v2 = await site.openTab(context, `/v2/?${site.place}`, site.v2);
  /* past v2's first check, which syncs on Wi-Fi */
  await v2.page.waitForTimeout(8000);
  await until(async () => ((await packsOf(v2.page)) ?? []).every(pack => pack.held));
  check(!!(await follows()), "v2's sync keeps the launch pack that v1 made for a star, with its recent launch");
  await context.close();
}
/** Case 10: a v1 pack holder on a metered link, whose worker is gone, opens v2. */
async function checkHolder(site: AreasSite): Promise<void> {
  const { check, until } = site;
  const { context } = await site.newDevice();
  const v1 = await site.openTab(context, `/?${site.place}`, site.v1);
  await keepInV1(v1.page);
  await until(async () => ((await packsOf(v1.page)) ?? []).some(pack => pack.held));
  await v1.page.evaluate(async () => {
    for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
  });
  await until(async () => !(await registered(v1.page)));
  await v1.page.close();
  const { page } = await site.openTab(context, `/v2/?${site.place}`, site.v2);
  const fresh = !(await isControlled(page));
  await until(() => isControlled(page));
  check(
    fresh &&
    (await page.evaluate(() => localStorage.getItem('av.packs'))) === '1',
    'v2 on a metered link starts the worker for the areas that v1 saved, and keeps them'
  );
  await context.close();
}
/** The first visit to v2 runs online even if the worker already serving v1 fails to store v2. */
async function checkMissingShell(site: AreasSite): Promise<void> {
  const { context } = await site.newDevice();
  const v1 = await site.openTab(context, `/?${site.place}`, site.v1);
  await v1.page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
  });
  await site.until(() => isControlled(v1.page));
  await v1.page.close();
  const manifest = '**/v2/precache.json';
  await context.route(manifest, route => route.abort());
  const link = `/v2/?${site.place}`;
  const { page } = await site.openTab(context, link, site.v2);
  await openOffline(page);
  await keepView(page, site);
  await site.until(async () => (await rowActs(page)).includes('area-retry'));
  site.check(
    (await packsOf(page))?.[0]?.held && !(await wholeRows(page)),
    'a saved area waits while the worker serving v1 is missing the v2 shell'
  );
  await context.unroute(manifest);
  await tap(page, 'area-retry');
  await site.until(async () => (await wholeRows(page)) === 1);
  await context.setOffline(true);
  await page.close();
  const fresh = await site.openTab(context, link, site.v2);
  await openOffline(fresh.page);
  await site.until(async () => (await wholeRows(fresh.page)) === 1);
  site.check(true, 'Retry stores v2 and a fresh tab opens its area without a connection');
  await context.close();
}

/** Case 11: the site's switch turns areas off in v2. */
async function checkSwitchOff(site: AreasSite): Promise<void> {
  const { check, until } = site;
  const off = join(site.site, 'sw-off.json');
  const before = await readFile(off, 'utf8');
  await writeFile(off, JSON.stringify({ off: true }));
  try {
    const { context } = await site.newDevice();
    await site.onWifi(context);
    const { page } = await site.openTab(context, `/v2/?${site.place}`, site.v2);
    await page.waitForTimeout(8000);
    check(!(await registered(page)), 'a v2 tab on Wi-Fi starts no worker while the site turns it off');
    await openOffline(page);
    await keepView(page, site);
    await page.waitForTimeout(5000);
    await until(async () => ((await packsOf(page)) ?? []).length === 0);
    check(true, 'a v2 download stores nothing while the site turns it off');
    await context.close();
  } finally {
    await writeFile(off, before);
  }
}
/** What each worker of `context` sees, for a step that waits on one: its state, its registration's workers, its windows and the caches. */
const workersOf = (context: BrowserContext): Promise<unknown[]> =>
  Promise.all(
    context.serviceWorkers().map(worker =>
      worker
        .evaluate(async () => {
          type Window = { readonly url: string; readonly visibilityState: string };
          const sw = self as unknown as {
            readonly clients: { matchAll(options: object): Promise<Window[]> };
            readonly registration: Record<'installing' | 'waiting' | 'active', { readonly state: string } | null>;
          };
          const { installing, waiting, active } = sw.registration;
          const windows = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
          return {
            url: location.href,
            workers: [installing?.state, waiting?.state, active?.state],
            windows: windows.map(client => [client.url, client.visibilityState]),
            caches: await caches.keys()
          };
        })
        .catch((failure: unknown) => String(failure))
    )
  );
/** Cases 12 and 13: an area through the swap, the way back, and a deploy that changes the engine, taken over while hidden. */
async function checkDeploys(site: AreasSite, engine: string): Promise<void> {
  const { check, until } = site;
  const { context } = await site.newDevice();
  await site.installed(context);
  const { page } = await site.openTab(context, `/v2/?${site.place}`, site.v2);
  await openOffline(page);
  await keepView(page, site);
  await until(async () => (await wholeRows(page)) === 1);

  await site.deploy('v2');
  // A second visible client must veto takeover. Keep the area through both changes in one installed tab.
  await site.updateWorker(page);
  await page.goto(`${site.baseUrl}/?${site.place}`, { waitUntil: 'commit' });
  await page.locator(`${site.v1}, ${site.v2}`).first().waitFor();
  await site.reloadUntil(page, site.v2);
  await context.setOffline(true);
  await page.reload();
  await page.locator(site.v2).waitFor();
  await openOffline(page);
  await until(async () => (await wholeRows(page)) === 1);
  await context.setOffline(false);
  await site.deploy('v1');
  await site.updateWorker(page);
  await site.reloadUntil(page, site.v1);
  await page.locator('#settings-open').click();
  await page.locator('#packs-button').click();
  await until(async () => (await page.locator('.packs-count').textContent()) === '1');
  check(true, 'an area saved in v2 stays through the swap, offline too, and through the way back');

  await page.goto(`${site.baseUrl}/v2/?${site.place}`, { waitUntil: 'commit' }).catch(async (error: unknown) => {
    throw new Error(`${String(error)} with ${JSON.stringify(await workersOf(context))}`);
  });
  await page.locator(site.v2).waitFor();
  /* the same v2 with its engine under another name, as a rebuild makes it */
  const other = `${site.web}-b`;
  await cp(site.web, other, { recursive: true });
  await renameWithImporters(other, engine.replace('assets/', ''));
  await site.prepareOther(other);
  /* the new worker stores its copy on install; only its activation drops the old one */
  const copied = (tab: Page, chunk: string): Promise<boolean> =>
    tab.evaluate(async name => {
      const v2 = (await caches.keys()).filter(key => key.startsWith('av-v2-'));
      return v2.length === 1 && !!(await caches.match(`/${name}`, { cacheName: v2[0] }));
    }, chunk);
  await until(() => copied(page, engine));
  await site.deploy('v1b');
  const renamed = await engineChunk(join(site.site));
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.update());
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await until(() => copied(page, renamed));
  await context.setOffline(true);
  await page.close();
  const fresh = await site.openTab(context, `/v2/?${site.place}`, site.v2);
  await openOffline(fresh.page);
  await until(async () => (await wholeRows(fresh.page)) === 1);
  check(
    renamed !== engine && (await copied(fresh.page, renamed)),
    'after a deploy that changes the engine and a takeover while hidden, v2 opens offline and lists the area'
  );
  await site.deploy('v1');
  await context.close();
}
/**
 * Gives `name` in the build `web` a new name, and so every file that changes with it, up to `index.html`: as with a rebuild, a
 * name stays bound to its content. Each changed file is renamed once, because chunks can import each other.
 */
async function renameWithImporters(web: string, name: string): Promise<void> {
  const assets = join(web, 'assets');
  const renamed = new Map<string, string>();
  const newName = (file: string): string => file.replace(/(\.[a-z]+)$/, 'b$1');
  let changed = [name];
  while (changed.length) {
    for (const file of changed) renamed.set(file, newName(file));
    const next: string[] = [];
    for (const file of [...(await readdir(assets)), '../index.html']) {
      if (!/\.(js|css|html)$/.test(file)) continue;
      const path = join(assets, file);
      const text = await readFile(path, 'utf8');
      let rewritten = text;
      for (const [from, to] of renamed) rewritten = rewritten.replaceAll(from, to);
      if (rewritten === text) continue;
      await writeFile(path, rewritten);
      if (file !== '../index.html' && !renamed.has(file)) next.push(file);
    }
    changed = next;
  }
  for (const [from, to] of renamed) await rename(join(assets, from), join(assets, to));
}

/** Runs every case; those that change the site run one after another. */
export async function checkAreas(site: AreasSite): Promise<void> {
  const engine = await engineChunk(site.v1Tree);
  await Promise.all([checkMetered(site, engine), checkStalls(site), checkMissingShell(site)]);
  await Promise.all([checkShared(site), checkFollowers(site), checkHolder(site)]);
  await checkSwitchOff(site);
  await checkDeploys(site, engine);
}
