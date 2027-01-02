/**
 * `pnpm smoke:screens`: opens every screen of v2 with the sample week on four screen sizes. Fails on an error, a part that does not load, a
 * command without effect, a button that is out of reach, below something else or without a click, a name of a button below something else, a
 * part of a page from which it cannot be scrolled, a chart that is not drawn at its own size, a Glide dial whose buttons a screen reader
 * cannot reach, or an unknown axe finding (WCAG 2.1 A and AA; text over the map is not checked).
 */
import { fileURLToPath } from 'node:url';
import axe from 'axe-core';
import type { Browser, Page } from 'playwright';
import { createServer } from 'vite';
import { SCREENS } from '../apps/web/test/screens.js';
import { openBrowser } from './built-site.js';

const SIZES = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 1280, height: 800 }
] as const;
/** The objects that `demo.html` provides to scripts. */
interface Demo {
  readonly S: {
    readonly t: number;
    readonly routes: unknown;
    readonly message: { readonly words: string; readonly done: boolean } | null;
  };
  act(text: string): void;
  isCommand(text: string): boolean;
  follow(search: string): void;
  reset(change: Start): void;
  render(): void;
}
interface Start {
  readonly hasNoMotion: boolean;
  readonly routes: unknown;
  readonly showsNames: boolean;
}

/** Buttons that are cut off, without a way to scroll to them. Runs in the page. */
function cutOff(): string[] {
  /* parts of a low pane that appear when it is pulled up, and marks at the edge of the map */
  const EXCEPT = '[inert], .map-marks, .credit, .grab, [data-later], .story:not([data-scroll])';
  const TOLERANCE = 3;
  const CUTS = new Set(['hidden', 'clip']);
  return [...document.querySelectorAll<HTMLElement>('.app :is(button, a, input)')].flatMap(button => {
    const at = button.getBoundingClientRect();
    if (!at.width || !at.height || button.closest(EXCEPT)) return [];
    /* what a box can scroll in one direction, no box around it cuts off in this direction */
    let [canScrollX, canScrollY] = [false, false];
    for (let box = button.parentElement; box; box = box.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(box);
      const edge = box.getBoundingClientRect();
      canScrollX ||= overflowX === 'auto';
      canScrollY ||= overflowY === 'auto';
      const isTall = CUTS.has(overflowY) && (at.bottom > edge.bottom + TOLERANCE || at.top < edge.top - TOLERANCE);
      const isWide = CUTS.has(overflowX) && (at.right > edge.right + TOLERANCE || at.left < edge.left - TOLERANCE);
      if ((isTall && !canScrollY) || (isWide && !canScrollX))
        return [`${button.outerHTML.slice(0, 80)} is cut off by ${box.className}`];
    }
    return [];
  });
}
/** Buttons below something else, which gets their clicks. Runs in the page. */
function covered(): string[] {
  /* some buttons are only for keyboards and screen readers */
  const EXCEPT = '[inert], .map-marks, .sr-only, .story:not([data-scroll])';
  const root = document.querySelector('.page') ?? document;
  return [...root.querySelectorAll<HTMLElement>('.app :is(button, a, input)')].flatMap(button => {
    const { left, top, width, height } = button.getBoundingClientRect();
    if (!width || !height || button.closest(EXCEPT)) return [];
    const [x, y] = [left + width / 2, top + height / 2];
    /* scrolled out of its list, or not on the screen */
    for (let box = button.parentElement; box; box = box.parentElement) {
      const edge = box.getBoundingClientRect();
      const isIn = x > edge.left && x < edge.right && y > edge.top && y < edge.bottom;
      if (!isIn && (box === document.documentElement || getComputedStyle(box).overflowY !== 'visible')) return [];
    }
    const hit = document.elementFromPoint(x, y);
    return button.contains(hit) ? [] : [`${button.outerHTML.slice(0, 80)} is below ${hit?.outerHTML.slice(0, 80)}`];
  });
}
/** Names of buttons below something else. Runs in the page. */
async function coveredNames(): Promise<string[]> {
  const opening = document.getAnimations().filter(one => one instanceof CSSTransition);
  await Promise.allSettled(opening.map(({ finished }) => finished));
  return [...document.querySelectorAll<HTMLElement>('.fab .word')].flatMap(name => {
    const { left, right, top, bottom } = name.getBoundingClientRect();
    const isFree = [left + 3, right - 3].every(x => name.contains(document.elementFromPoint(x, (top + bottom) / 2)));
    return isFree || left === right ? [] : [`The name ${name.textContent} is below something else`];
  });
}
/** Boxes without anything to scroll that keep the page below them from scrolling. Runs in the page. */
function stuck(): string[] {
  return [...document.querySelectorAll<HTMLElement>('[data-scroll] *')]
    .filter(box => {
      const { overflowY, overscrollBehaviorY } = getComputedStyle(box);
      return overflowY === 'auto' && overscrollBehaviorY !== 'auto' && box.scrollHeight <= box.clientHeight;
    })
    .map(box => `${box.className} does not let the page scroll`);
}
/** Charts that a style has resized, so their hours are not where a touch picks them. Runs in the page. */
function resized(): string[] {
  return [...document.querySelectorAll<SVGSVGElement>('svg.chart')].flatMap(chart => {
    const scale = chart.getScreenCTM()?.a ?? 1;
    return Math.abs(scale - 1) < 0.004 ? [] : [`${chart.getAttribute('aria-label')} is drawn at ${scale.toFixed(3)}`];
  });
}
/** Clicks the buttons on sliders with the mouse. A slider that keeps the pointer gets their clicks. */
async function clickOnSliders(page: Page): Promise<string[]> {
  const problems: string[] = [];
  for (const button of await page.$$('.app [data-slide] button[data-act]')) {
    const box = await button.boundingBox();
    if (!box) continue;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    const isOnTop = await button.evaluate((el, at) => el.contains(document.elementFromPoint(at[0]!, at[1]!)), [x, y]);
    if (!isOnTop) continue;
    await button.evaluate(el => el.addEventListener('click', () => (el.dataset['clicked'] = ''), { once: true }));
    await page.mouse.click(x, y);
    if (!(await button.evaluate(el => 'clicked' in el.dataset)))
      problems.push(`${await button.getAttribute('data-act')} gets no click`);
  }
  return problems;
}
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
/**
 * Known axe findings: a rule, the elements it finds that match a selector, and why they stay: the issue that fixes them, or why axe is wrong.
 * A known finding that is found on no screen fails too, so the list stays true.
 */
const AXE_KNOWN: readonly { readonly rule: string; readonly where: string; readonly why: string }[] = [
  {
    rule: 'label-content-name-mismatch',
    where: 'g[role=button]',
    why: 'the values drawn under a tap area are no label'
  },
  {
    rule: 'label-content-name-mismatch',
    where: '.wind-ref',
    why: 'it shows both words, the chosen one first in its name'
  },
  { rule: 'label-content-name-mismatch', where: '.board-row', why: '#2727' },
  { rule: 'label-content-name-mismatch', where: '.title[data-act^="route-page:"]', why: '#2728' }
];
/** `AXE_PLANT=1` adds a button without a name to every screen, so the smoke must fail. */
const isPlanted = process.env['AXE_PLANT'] === '1';
const axeSeen = new Set<number>();
/** axe's findings on the app that are not known, one for each rule and element. Notes which known findings it saw. */
async function axeFindings(page: Page): Promise<string[]> {
  const [found, seen] = await page.evaluate(
    async ([tags, known, planted]) => {
      /* finish transitions: axe reads a half-faded word as low contrast */
      for (const motion of document.getAnimations()) if (motion instanceof CSSTransition) motion.finish();
      const app = document.querySelector('.app')!;
      const plant = planted ? app.appendChild(document.createElement('button')) : null;
      const { violations } = await (globalThis as unknown as { axe: typeof axe }).axe.run(app, {
        runOnly: { type: 'tag', values: tags },
        resultTypes: ['violations'],
        elementRef: true
      });
      /* axe joins the texts beside each other ("Elfer2400 m"): a name that holds every visible text, word for word and in order, is its label */
      const words = (text: string | null): string =>
        ` ${(text ?? '')
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, ' ')
          .trim()} `;
      const holdsWords = (el: Element): boolean => {
        const name = words(el.getAttribute('aria-label'));
        const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let from = 0;
        for (let text = texts.nextNode(); text; text = texts.nextNode()) {
          const said = words(text.textContent);
          if (!said.trim() || text.parentElement!.closest('[aria-hidden="true"]')) continue;
          const at = name.indexOf(said, from);
          if (at < 0) return false;
          from = at + said.length - 1;
        }
        return true;
      };
      const seen = new Set<number>();
      const found = violations.flatMap(({ id, impact, nodes }) =>
        nodes.flatMap(({ target, element }) => {
          if (id === 'label-content-name-mismatch' && element && holdsWords(element)) return [];
          const at = known.findIndex(({ rule, where }) => rule === id && element?.matches(where));
          if (at >= 0) seen.add(at);
          return at >= 0 ? [] : [`${id} (${impact}): ${target.join(' ')}`];
        })
      );
      plant?.remove();
      return [found, [...seen]] as const;
    },
    [AXE_TAGS, AXE_KNOWN, isPlanted] as const
  );
  for (const at of seen) axeSeen.add(at);
  return found.map(problem => `axe ${problem}`);
}
/** The driver opens the Stubai pickup link before Route has loaded. */
async function checkPickup(browser: Browser, url: string): Promise<void> {
  const page = await browser.newPage({ viewport: SIZES[0], hasTouch: true, isMobile: true });
  /* Data Saver disables the idle preload. */
  await page.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true } }));
  await page.goto(url);
  await page.waitForSelector('[data-shell="ready"] .timebar');
  await page.evaluate(() => {
    const { windmark } = globalThis as unknown as { windmark: Demo };
    if (windmark.isCommand('route')) throw new Error('Route already loaded');
    windmark.follow(
      '?route=%7B_w%7EGwp_dAzmO%7EzJ%7BmO_%7BJkz%40_fH&routeAt=2026-08-13T08:00:00Z&routeSpeed=20&driver=1'
    );
  });
  await page.waitForSelector('.pickup');
  const landing = await page.locator('.pickup h2').textContent();
  const when = await page.locator('.pickup-when b').textContent();
  const directions = await page.locator('.pickup a').getAttribute('href');
  // The sample wind changes every quarter-hour. Arrival at 11:14:59 rounds to the nearest ten minutes.
  if (landing !== 'Fulpmes' || when !== 'Thu 13, 11:10' || !directions?.includes('destination='))
    throw new Error(`Wrong pickup: ${landing} ${when} ${directions}`);
  await page.close();
}

/** The shell sets data-shell after every draw. Wait through any follow-up layout and lazy command. */
async function draw(app: Demo, action: string | Start): Promise<string | null> {
  const root = document.querySelector('[data-shell="ready"]')!;
  const before = typeof action === 'string' ? JSON.stringify(app.S) : null;
  let draws = 0;
  const observer = new MutationObserver(() => draws++);
  observer.observe(root, { attributeFilter: ['data-shell'] });
  try {
    if (typeof action !== 'string') {
      app.reset(action);
      app.render();
    } else if (action.startsWith('?')) app.follow(action);
    else app.act(action);
    for (const end = performance.now() + 10_000; performance.now() < end;) {
      const previous = draws;
      await new Promise(requestAnimationFrame);
      if (
        !draws ||
        draws !== previous ||
        root.querySelector(
          '.app > .loading, .app > [role=status] > .loading, .page > .loading, .picture-wait > .loading'
        )
      )
        continue;
      if (before !== null && JSON.stringify(app.S) === before) continue;
      const message = app.S.message;
      return message && !message.done ? message.words : null;
    }
    return `${typeof action === 'string' ? action : 'reset'} did not draw or settle`;
  } finally {
    observer.disconnect();
  }
}
async function checkOn(size: (typeof SIZES)[number], browser: Browser, url: string): Promise<string[]> {
  const isPhone = size.width < 1000;
  const page = await browser.newPage({ viewport: size, hasTouch: isPhone, isMobile: isPhone });
  /* tsx wraps named functions of page code in `__name`, which the page lacks */
  await page.addInitScript({ content: `${axe.source};globalThis.__name = f => f;` });
  const problems: string[] = [];
  let screen = 'start';
  const add = (problem: string): void => {
    problems.push(`${size.width}×${size.height} ${screen}: ${problem.slice(0, 300)}`);
  };
  page.on('pageerror', error => add(String(error)));
  page.on('console', message => message.type() === 'error' && add(message.text()));
  await page.goto(url);
  await page.waitForSelector('[data-shell="ready"] :is(.timebar, .weekline)');
  const demo = await page.evaluateHandle(() => (globalThis as unknown as { windmark: Demo }).windmark);
  const routes = await demo.evaluate(app => app.S.routes);
  const run = async (action: string | Start): Promise<void> => {
    const problem = await demo.evaluate(draw, action);
    if (problem) throw new Error(`${size.width}×${size.height} ${screen}: ${problem}`);
  };
  await run({ hasNoMotion: true, routes, showsNames: true });
  for (const problem of await page.evaluate(coveredNames)) add(problem);
  for (const [name, acts] of Object.entries(SCREENS)) {
    screen = name;
    await run({ hasNoMotion: true, routes, showsNames: false });
    for (const act of acts) await run(act);
    for (const check of [cutOff, covered, stuck, resized])
      for (const problem of await page.evaluate(check)) add(problem);
    if (!isPhone) for (const problem of await clickOnSliders(page)) add(problem);
    for (const problem of await axeFindings(page)) add(problem);
    if (name === 'windgram') {
      const hour = await demo.evaluate(app => app.S.t);
      await page.locator('[role=tab][data-act="page:windgram"]').press('ArrowRight');
      await page.locator('[data-act="page:meteogram"][aria-selected=true]:focus').waitFor();
      if ((await demo.evaluate(app => app.S.t)) !== hour) add('Moving between chart tabs changed the hour');
    }
    if (name === 'glide tuned') {
      // The buttons of a dial are beside its slider, where screen readers reach them.
      const tree = await page.locator('[data-slide="dial:ratio"]').ariaSnapshot();
      const shape = tree.replaceAll("'", '').replace(/(slider "[^"]*"): .*/, '$1');
      const DIAL = '- group:\n  - slider "Glide ratio"\n  - button "Glide ratio: less"\n  - button "Glide ratio: more"';
      if (shape !== DIAL) add(`The ratio dial reads as ${JSON.stringify(tree)}`);
    }
    if (isPhone && name === 'route') {
      await run('later:-2'); // Stubai has a cloud warning at 10:00.
      const warning = page.locator('.values [data-act^="route-at:"]').first();
      const metres = (await warning.getAttribute('data-act'))!.split(':')[1];
      await warning.locator('.sign').tap();
      await page.locator(`.route-side [role=slider][aria-valuenow="${metres}"]`).waitFor();
    }
  }
  await page.close();
  return problems;
}

const server = await createServer({
  root: fileURLToPath(new URL('../apps/web', import.meta.url)),
  server: { port: 0 },
  logLevel: 'warn'
});
await server.listen();
const browser = await openBrowser();
try {
  const problems: string[] = [];
  const url = `${server.resolvedUrls!.local[0]}demo.html`;
  await checkPickup(browser, url);
  // Each size owns a browser context. Limit concurrent maps on software-rendered CI.
  for (let i = 0; i < SIZES.length; i += 2) {
    const pair = await Promise.all(SIZES.slice(i, i + 2).map(size => checkOn(size, browser, url)));
    problems.push(...pair.flat());
  }
  for (const [at, { rule, where, why }] of AXE_KNOWN.entries())
    if (!axeSeen.has(at)) problems.push(`axe ${rule} on ${where} is gone: remove it from AXE_KNOWN (${why})`);
  if (problems.length) throw new Error(`Problems on the screens of v2:\n${problems.join('\n')}`);
  console.log(`SCREENS ok ${Object.keys(SCREENS).length} on ${SIZES.length} sizes`);
} finally {
  await browser.close();
  await server.close();
}
