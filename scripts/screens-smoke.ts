/**
 * `pnpm smoke:screens`: every screen of v2 on the invented week, one after another, on four sizes of glass. Nothing complains, and no button is
 * cut off where a finger cannot scroll to it.
 */
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { createServer } from 'vite';
import { SCREENS } from '../apps/web/test/screens.js';

const SIZES = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 1280, height: 800 }
] as const;
/** What `demo.html` offers to scripts. */
interface Demo {
  readonly S: { readonly routes: unknown };
  act(text: string): void;
  reset(change: { readonly still: boolean; readonly routes: unknown }): void;
}

/** Runs in the page. Below its middle stop a pane keeps the rest for later: whoever pulls it up gets to it. */
function cutOff(): string[] {
  const LATER = '[inert], .map-marks, .credit, .grab, [data-later], .story:not([data-scroll])';
  const SPARE = 3;
  return [...document.querySelectorAll<HTMLElement>('.app :is(button, a, input)')].flatMap(button => {
    const at = button.getBoundingClientRect();
    if (!at.width || !at.height || button.closest(LATER)) return [];
    /* once a box scrolls in a direction, nothing around it hides anything in that direction */
    let [canScrollX, canScrollY] = [false, false];
    for (let box = button.parentElement; box; box = box.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(box);
      const edge = box.getBoundingClientRect();
      canScrollX ||= overflowX === 'auto';
      canScrollY ||= overflowY === 'auto';
      const isTall = overflowY === 'hidden' && (at.bottom > edge.bottom + SPARE || at.top < edge.top - SPARE);
      const isWide = overflowX === 'hidden' && (at.right > edge.right + SPARE || at.left < edge.left - SPARE);
      if ((isTall && !canScrollY) || (isWide && !canScrollX))
        return [`${button.outerHTML.slice(0, 80)} is cut off by ${box.className}`];
    }
    return [];
  });
}
/** Every draw may ask for another one; after a few of them a screen is complete. */
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await new Promise(done => requestAnimationFrame(() => setTimeout(done, 10)));
}
async function checkOn(size: (typeof SIZES)[number], browser: Browser, url: string): Promise<string[]> {
  const isPhone = size.width < 1000;
  const page = await browser.newPage({ viewport: size, hasTouch: isPhone, isMobile: isPhone });
  const wrong: string[] = [];
  let screen = 'start';
  const add = (words: string): void => {
    wrong.push(`${size.width}×${size.height} ${screen}: ${words.slice(0, 300)}`);
  };
  page.on('pageerror', error => add(String(error)));
  page.on('console', message => message.type() === 'error' && add(message.text()));
  await page.goto(url);
  await page.waitForSelector('[data-shell="ready"] :is(.timebar, .weekline)');
  const demo = await page.evaluateHandle(() => (globalThis as unknown as { windmark: Demo }).windmark);
  const routes = await demo.evaluate(app => app.S.routes);
  for (const [name, acts] of Object.entries(SCREENS)) {
    screen = name;
    await demo.evaluate((app, kept) => app.reset({ still: true, routes: kept }), routes);
    await page.evaluate(settle);
    for (const act of acts) {
      await demo.evaluate((app, text) => app.act(text), act);
      await page.evaluate(settle);
    }
    for (const words of await page.evaluate(cutOff)) add(words);
  }
  await page.close();
  return wrong;
}

const server = await createServer({
  root: fileURLToPath(new URL('../apps/web', import.meta.url)),
  server: { port: 0 },
  logLevel: 'warn'
});
await server.listen();
const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
try {
  const wrong: string[] = [];
  for (const size of SIZES) wrong.push(...(await checkOn(size, browser, `${server.resolvedUrls!.local[0]}demo.html`)));
  if (wrong.length) throw new Error(`Wrong on the screens of v2:\n${wrong.join('\n')}`);
  console.log(`SCREENS ok ${Object.keys(SCREENS).length} on ${SIZES.length} sizes`);
} finally {
  await browser.close();
  await server.close();
}
