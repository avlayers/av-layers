/**
 * Screenshot parity between two checkouts on the synthetic offline fixture.
 *
 *   pnpm visual-check --baseline ../main --out output/visual
 *   pnpm preview:screens [--baseline origin/main] [--out output/screens]
 *
 * Generates the fixture once, serves it from the baseline checkout and from this checkout in
 * turn, captures every case with motion reduced, UTC and `Date` fixed at the fixture's start,
 * after the network and the map settle, and compares each pair with pixelmatch. `--baseline`
 * takes a checkout or a git ref (screens default: the merge base with origin/main); a ref gets a
 * temporary worktree under `output/screens/`. Map cases cover theme × layer × viewport.
 * `--screens` cases cover chrome × state × viewport over a hidden map canvas, with
 * `--max-diff 0`, and fail where a control's target misses 44 px (`missedTargets`). Exits non-zero
 * when any case fails or differs by more than `--max-diff` (fraction of pixels, default 0.002).
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { chromium, type Browser, type Page } from 'playwright';
import { MAP_THEMES } from '../apps/preview/src/themes/registry.js';
import { prepareFixtureData, startFixtureStack } from './fixture-stack.js';

const LAYER_SETS: Readonly<Record<string, string>> = {
  lift: 'lift=1&clouds=0&rain=0&isobars=0&wind=0',
  clouds: 'lift=0&clouds=1&rain=0&isobars=0&wind=0',
  rain: 'lift=0&clouds=0&rain=1&isobars=0&wind=0',
  isobars: 'lift=0&clouds=0&rain=0&isobars=1&wind=0',
  barbs: 'lift=0&clouds=0&rain=0&isobars=0&wind=1&wstyle=barbs',
  all: 'lift=1&clouds=1&rain=1&isobars=1&wind=1&wstyle=barbs'
};
const CAMERA = 'lat=40&lon=-100&z=4.5';

interface Viewport { width: number; height: number; touch?: boolean }
const MAP_VIEWPORTS: Readonly<Record<string, Viewport>> = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } };
const SCREEN_VIEWPORTS: Readonly<Record<string, Viewport>> = {
  desktop: { width: 1400, height: 860 },
  phone: { width: 390, height: 844, touch: true },
  narrow: { width: 360, height: 780, touch: true },
  // An upright phone under browser toolbars: short, yet portrait.
  short: { width: 375, height: 548, touch: true },
  // Between the narrow-card and wide layouts.
  tablet: { width: 700, height: 844, touch: true },
  landscape: { width: 844, height: 390, touch: true }
};
const CHROME_THEMES = { light: 'stone', dark: 'slate' } as const;

/** One chrome state: `input` limits it to mouse or touch viewports. */
interface ScreenState { input?: 'mouse' | 'touch'; act?(page: Page, viewport: Viewport): Promise<void> }
const SCREEN_STATES: Readonly<Record<string, ScreenState>> = {
  idle: {},
  menu: { act: page => page.click('#more-menu > summary') },
  key: { act: page => page.click('#legend-key-toggle') },
  point: { act: (page, { width, height, touch }) => touch ? page.touchscreen.tap(width / 2, height / 2) : page.mouse.click(width / 2, height / 2) },
  windgram: { act: page => page.keyboard.press('f') },
  toasts: {
    act: page => page.evaluate(() => {
      for (const toast of document.querySelectorAll<HTMLElement>('#toasts .toast')) {
        toast.hidden = false;
        const text = toast.querySelector('.toast-text');
        if (text && !text.textContent) text.textContent = 'Sample notice';
      }
    })
  },
  hover: { input: 'mouse', act: page => page.hover('#layer-picker button:nth-child(2)') },
  timeline: {
    input: 'mouse',
    act: async page => {
      const box = await page.locator('.ct-track').boundingBox();
      if (box) await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2);
    }
  },
  reticle: {
    input: 'touch',
    // A finger held mid-pan: the reticle shows until the pan ends.
    act: async (page, { width, height }) => {
      const cdp = await page.context().newCDPSession(page);
      const at = (y: number) => [{ x: width / 2, y }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(height / 2) });
      for (const step of [10, 20, 30, 40]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(height / 2 + step) });
    }
  }
};
/**
 * Controls whose 44 px target misses: `elementFromPoint` 21.5 px from the centre on each axis must hit the
 * control (its `::before` counts) or a neighbour in a `[role=group]`, `aside` or `section` holding both, and the
 * centre must not fall to another control's pad. Probes off screen or on an open popover, and controls under another layer, pass.
 * Exempt: MapLibre's controls, inline disclosures and text links, and the Windgram key at the foot of its scroll box.
 */
function missedTargets(): string[] {
  const CONTROL = 'button, summary, [role="button"], a[href]';
  const EXEMPT = '.maplibregl-ctrl, .sr-only, details:not(.pop) > summary, .av-windgram-key-btn';
  const controls = [...document.querySelectorAll<HTMLElement>(CONTROL)].filter(control => {
    const box = control.getBoundingClientRect();
    return box.width > 2 && box.height > 2 && control.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !control.closest(EXEMPT)
      && !(control.tagName === 'A' && getComputedStyle(control).display === 'inline');
  });
  const name = (control: Element) => control.id ? `#${control.id}` : `${control.tagName.toLowerCase()}.${[...control.classList].join('.')}[${control.getAttribute('aria-label') ?? control.textContent?.trim().slice(0, 20)}]`;
  // A neighbour counts when one set holds both.
  const GROUP = '[role="group"], aside, section';
  return controls.flatMap(control => {
    const box = control.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
    const top = document.elementFromPoint(x, y);
    if (!control.contains(top)) {
      // A control whose pad alone reaches the centre takes its taps; a control or layer over the box covers it.
      const other = top?.closest(CONTROL), at = other?.getBoundingClientRect();
      const apart = at && (at.right <= box.left || at.left >= box.right || at.bottom <= box.top || at.top >= box.bottom);
      return other && apart ? [`${name(control)} centre taken by ${name(other)}`] : [];
    }
    const misses = [[-21.5, 0], [21.5, 0], [0, -21.5], [0, 21.5]].filter(([dx, dy]) => {
      const px = x + dx!, py = y + dy!;
      if (px < 0 || py < 0 || px >= innerWidth || py >= innerHeight) return false;
      const hit = document.elementFromPoint(px, py);
      if (!hit || control.contains(hit)) return false;
      // An open popover over the probe covers it, and a summary's own popover sits beside it.
      const pop = hit.closest('details[open]');
      if (pop && (!pop.contains(control) || control.parentElement === pop)) return false;
      const other = hit.closest(CONTROL);
      for (let set = control.closest(GROUP); other && set; set = set.parentElement?.closest(GROUP) ?? null) if (set.contains(other)) return false;
      return true;
    });
    return misses.length ? [`${name(control)} ${Math.round(box.width)}×${Math.round(box.height)} ${misses.map(([dx, dy]) => dx ? (dx < 0 ? 'left' : 'right') : dy! < 0 ? 'up' : 'down').join(' ')}`] : [];
  });
}
/** `missedTargets` as page source; tsx wraps inner functions in `__name`, which the page lacks. */
const MISSED_TARGETS = `(() => { const __name = f => f; return (${missedTargets})(); })()`;
const HIDE_MAP = '#map canvas { opacity: 0 !important; }';

interface Case { name: string; query: string; viewport: Viewport; theme: string; state?: ScreenState; hideMap?: boolean }

function mapCases(themes: readonly string[]): Case[] {
  return themes.flatMap(theme => Object.entries(LAYER_SETS).flatMap(([layers, query]) => Object.entries(MAP_VIEWPORTS).map(([size, viewport]) =>
    ({ name: `${theme}-${layers}-${size}`, query: `${CAMERA}&${query}`, viewport, theme }))));
}

function screenCases(): Case[] {
  return Object.entries(CHROME_THEMES).flatMap(([chrome, theme]) => Object.entries(SCREEN_VIEWPORTS).flatMap(([size, viewport]) =>
    Object.entries(SCREEN_STATES).filter(([, state]) => !state.input || (state.input === 'touch') === !!viewport.touch).map(([name, state]) =>
      ({ name: `${chrome}-${size}-${name}`, query: CAMERA, viewport, theme, state, hideMap: true }))));
}

/** Screenshots of `cases`; with `misses`, also each case's `missedTargets`. */
async function capture(browser: Browser, baseUrl: string, cases: readonly Case[], now: number, themeParam: (theme: string) => string, jobs: number, misses?: Map<string, string[]>): Promise<Map<string, Buffer>> {
  const shots = new Map<string, Buffer>(), queue = [...cases];
  const settle = async (page: Page, ms: number) => {
    await page.waitForLoadState('networkidle');
    // The map has drawn the selection (`av:presented`, platform/trace.ts); bounded for views without one.
    await page.waitForFunction(() => performance.getEntriesByName('av:presented').length > 0, null, { timeout: 10_000 }).catch(() => undefined);
    await page.waitForTimeout(ms);
  };
  const worker = async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      const { width, height, touch = false } = c.viewport;
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch, reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
      // Date stays at `now` while timers run, so relative ages cannot drift between runs.
      await context.clock.setFixedTime(now);
      const page = await context.newPage();
      await page.goto(`${baseUrl}/?${c.query}&theme=${themeParam(c.theme)}`, { waitUntil: 'networkidle' });
      if (c.hideMap) await page.addStyleTag({ content: HIDE_MAP });
      await page.waitForTimeout(2_500);
      await settle(page, 1_000);
      if (c.state?.act) {
        await c.state.act(page, c.viewport);
        await settle(page, 2_500);
      }
      // Two equal shots in a row: the camera and late layout have settled.
      const shoot = () => page.screenshot({ animations: 'disabled', caret: 'hide' });
      let shot = await shoot();
      for (let tries = 0; tries < 8; tries++) {
        await page.waitForTimeout(400);
        const next = await shoot();
        if (next.equals(shot)) break;
        shot = next;
      }
      shots.set(c.name, shot);
      if (misses) misses.set(c.name, await page.evaluate<string[]>(MISSED_TARGETS));
      await context.close();
    }
  };
  await Promise.all(Array.from({ length: jobs }, worker));
  return shots;
}

function diffPixels(a: Buffer, b: Buffer): { pixels: number; fraction: number; diff: PNG } {
  const left = PNG.sync.read(a), right = PNG.sync.read(b);
  if (left.width !== right.width || left.height !== right.height) return { pixels: Infinity, fraction: 1, diff: new PNG({ width: 1, height: 1 }) };
  const diff = new PNG({ width: left.width, height: left.height });
  const pixels = pixelmatch(left.data, right.data, diff.data, left.width, left.height, { threshold: 0.1 });
  return { pixels, fraction: pixels / (left.width * left.height), diff };
}

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();

/** A checkout path as given, or a temporary worktree of a git ref with its dependencies installed; `remove` drops the worktree. */
function baselineCheckout(target: string): { dir: string; remove(): void } {
  if (existsSync(target)) return { dir: resolve(target), remove() {} };
  const dir = resolve('output', 'screens', `base-${git('rev-parse', '--short', `${target}^{commit}`)}`);
  const remove = () => { git('worktree', 'remove', '--force', dir); };
  if (existsSync(dir)) remove();
  git('worktree', 'add', '--detach', dir, target);
  const install = (...flags: string[]) => execFileSync('pnpm', ['install', '--frozen-lockfile', ...flags], { cwd: dir, stdio: 'inherit' });
  try {
    try { install('--offline'); } catch { install(); }
  } catch (error) {
    remove();
    throw new Error(`pnpm install failed in the baseline worktree for ${target}; check network access to the registry`, { cause: error });
  }
  return { dir, remove };
}

async function main(): Promise<void> {
  const { values } = parseArgs({ strict: true, allowPositionals: false, options: {
    baseline: { type: 'string' }, out: { type: 'string' }, themes: { type: 'string' }, screens: { type: 'boolean' },
    alias: { type: 'string', multiple: true }, 'max-diff': { type: 'string' }, jobs: { type: 'string' }, keep: { type: 'boolean' }
  } });
  const screens = values.screens ?? false;
  const baselineTarget = values.baseline ?? (screens ? git('merge-base', 'HEAD', 'origin/main') : undefined);
  if (!baselineTarget) throw new Error('--baseline <checkout|ref> is required');
  // --alias old=new captures the baseline with `old` and the candidate with `new`.
  const aliases = new Map((values.alias ?? []).map(pair => pair.split('=') as [string, string]));
  const maxDiff = Number(values['max-diff'] ?? (screens ? '0' : '0.002'));
  const out = resolve(values.out ?? (screens ? 'output/screens' : 'output/visual'));
  await mkdir(out, { recursive: true });
  const cases = screens ? screenCases() : mapCases(values.themes?.split(',') ?? [...MAP_THEMES]);
  const jobs = Number(values.jobs ?? '3');
  if (!Number.isInteger(jobs) || jobs < 1) throw new Error('--jobs must be a positive integer');
  const data = await prepareFixtureData();
  const args = process.platform === 'linux' ? ['--no-sandbox'] : undefined;
  const browser = await chromium.launch({ args }).catch(() => chromium.launch({ args, channel: 'chrome' }))
    .catch(async (error: unknown) => { await data.dispose(); throw error; });
  let baseline: ReturnType<typeof baselineCheckout> | undefined;
  try {
    baseline = baselineCheckout(baselineTarget);
    const baselineDir = baseline.dir;
    const misses = screens ? new Map<string, string[]>() : undefined;
    const run = async (root: string | undefined, param: (theme: string) => string, probe?: Map<string, string[]>) => {
      const stack = await startFixtureStack(data, root);
      try { return await capture(browser, stack.baseUrl, cases, data.now, param, jobs, probe); }
      finally { await stack.close(); }
    };
    const before = await run(baselineDir, theme => [...aliases].find(([, next]) => next === theme)?.[0] ?? theme);
    const after = await run(undefined, theme => theme, misses);
    const report: { case: string; pixels: number; fraction: number; ok: boolean; missed?: string[] }[] = [];
    for (const { name } of cases) {
      const a = before.get(name)!, b = after.get(name)!;
      const { pixels, fraction, diff } = diffPixels(a, b);
      const missed = misses?.get(name) ?? [];
      const ok = fraction <= maxDiff && !missed.length;
      report.push({ case: name, pixels, fraction: Number(fraction.toFixed(5)), ok, ...missed.length ? { missed } : {} });
      if (!ok || values.keep) {
        await writeFile(join(out, `${name}.baseline.png`), a);
        await writeFile(join(out, `${name}.candidate.png`), b);
        await writeFile(join(out, `${name}.diff.png`), PNG.sync.write(diff));
      }
    }
    await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
    const failed = report.filter(r => !r.ok);
    console.log(`${report.length - failed.length}/${report.length} cases within ${maxDiff}`);
    for (const r of failed) console.log(`DIFF ${r.case} ${r.pixels} px (${r.fraction})${r.missed ? `; under 44 px: ${r.missed.join(', ')}` : ''}`);
    process.exitCode = failed.length ? 1 : 0;
  } finally {
    await browser.close();
    await data.dispose();
    baseline?.remove();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(`visual-check: ${error instanceof Error ? error.stack ?? error.message : String(error)}`); process.exitCode = 1; });
}
