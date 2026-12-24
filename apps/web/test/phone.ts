/** The whole app on the sample week, in a page without pixels: every screen is built and every command runs, nothing is measured or painted. For tests that start with `@vitest-environment happy-dom`. */
import { readFileSync } from 'node:fs';
import { createSampleFeed, ROUTES, sampleLand, type SampleFeed, type SampleOptions } from '@av/sample';
import { xy } from '@av/pilot';
import { sampleAssets } from '@av/sample/assets';
import { createSheet } from '@av/map';
import { start } from '../src/app.ts';
import { act, isCommand, render } from '../src/core/run.ts';
import { S } from '../src/core/state.ts';
import { exorcise } from '../src/shell/ghosts.ts';
import { warmUp } from '../src/shell/panes.ts';

const assets = sampleAssets();
/** Routes a pilot kept. */
export const KEPT = ROUTES.map(({ id, name, pts }) => ({ id, name, points: pts.map(([lat, lon]) => xy(lat, lon)) }));
export const NOON = 13;
/** How to get to every screen from the map. */
export const SCREENS: Readonly<Record<string, readonly string[]>> = {
  map: [],
  words: ['words'],
  launch: ['open:elfer'],
  sky: ['open:elfer', 'page:sky'],
  checks: ['open:elfer', 'page:why'],
  sounding: ['open:elfer', 'page:sound'],
  models: ['open:elfer', 'page:models'],
  runs: ['open:elfer', 'page:runs'],
  live: ['open:elfer', 'page:live'],
  place: ['open:elfer', 'page:info'],
  above: ['open:elfer', 'page:sky', 'above'],
  week: ['open:elfer', 'week'],
  'tow field': ['open:aying', 'page:why'],
  anywhere: ['here:196000,129000'],
  'where no forecast is': ['here:196000,131000'],
  'my launches': ['board'],
  'launches in view': ['board', 'list:view'],
  layers: ['layers'],
  glide: ['open:elfer', 'glide'],
  route: ['route', 'route-load:stubai'],
  legs: ['route', 'route-load:stubai', 'route-page:legs'],
  group: ['route', 'route-load:stubai', 'route-page:group'],
  wave: ['route', 'route-load:stubai', 'route-page:wave'],
  send: ['route', 'route-load:stubai', 'route-page:send'],
  'saved routes': ['route', 'route-page:saved'],
  zone: ['open:seegrube', 'zone:'],
  frame: ['frame'],
  find: ['show:find'],
  you: ['show:you'],
  share: ['open:elfer', 'show:share'],
  driver: ['route', 'route-load:stubai', 'show:driver'],
  brief: ['open:elfer', 'show:brief'],
  offline: ['show:offline'],
  guide: ['show:guide'],
  'guide days': ['show:guide', 'guide:days'],
  'guide map': ['show:guide', 'guide:map'],
  'guide numbers': ['show:guide', 'guide:nums'],
  'guide trust': ['show:guide', 'guide:trust'],
  'guide hands': ['show:guide', 'guide:hands'],
  keys: ['show:keys'],
  sources: ['show:sources'],
  report: ['show:report'],
  privacy: ['show:privacy'],
  robot: ['show:robot'],
  install: ['show:install'],
  '3D': ['open:elfer', 'relief'],
  'on launch in 3D': ['open:elfer', 'relief', 'stand']
};
/** A pen that draws nothing but knows how wide words are. */
function pen(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const picture = (w: number, h: number) => ({
    width: w,
    height: h,
    data: new Uint8ClampedArray(Math.max(0, Math.round(w) * Math.round(h) * 4))
  });
  const known: Record<string, unknown> = {
    canvas,
    measureText: (text: string) => ({ width: text.length * 7 }),
    createImageData: picture,
    getImageData: (_x: number, _y: number, w: number, h: number) => picture(w, h),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    createPattern: () => null
  };
  return new Proxy(known, {
    get: (own, key) => (key in own ? own[key as string] : () => {}),
    set: (own, key, value) => {
      own[key as string] = value;
      return true;
    }
  }) as unknown as CanvasRenderingContext2D;
}

/** A graphics card that says yes to everything and shows nothing. */
function card(canvas: HTMLCanvasElement): WebGLRenderingContext {
  const known: Record<string, unknown> = {
    canvas,
    getExtension: () => null,
    getAttribLocation: () => 0,
    getError: () => 0,
    isContextLost: () => false,
    checkFramebufferStatus: () => 1,
    getShaderInfoLog: () => '',
    getProgramInfoLog: () => ''
  };
  return new Proxy(known, {
    get: (own, key) =>
      key in own
        ? own[key as string]
        : /^[A-Z][A-Z0-9_]+$/.test(String(key))
          ? 1
          : String(key).startsWith('create')
            ? () => ({})
            : () => true
  }) as unknown as WebGLRenderingContext;
}

interface Phone {
  readonly root: HTMLElement;
  readonly feed: SampleFeed;
  /** Runs commands one after another and lets the screen settle after each. */
  go(...acts: readonly string[]): Promise<void>;
  settle(): Promise<void>;
}
/** One phone for each test file: the app has one state. */
export async function openPhone({
  w = 390,
  h = 844,
  begin,
  ...options
}: { readonly w?: number; readonly h?: number; readonly begin?: () => void } & Omit<
  SampleOptions,
  'assets'
> = {}): Promise<Phone> {
  Object.assign(HTMLCanvasElement.prototype, {
    getContext(this: HTMLCanvasElement, kind: string) {
      return kind === '2d' ? pen(this) : kind === 'webgl' ? card(this) : null;
    }
  });
  Object.assign(Element.prototype, {
    animate: () => ({ cancel() {}, finish() {}, finished: Promise.resolve(), onfinish: null, addEventListener() {} }),
    getAnimations: () => [],
    setPointerCapture() {},
    scrollIntoView() {}
  });
  /* outlines are kept for hit tests only, which no test asks for */
  const outline = new Proxy(class {}, { construct: () => new Proxy({}, { get: () => () => {} }) });
  if (!('Path2D' in globalThis)) Object.assign(globalThis, { Path2D: outline });
  /* the only file a screen loads by itself */
  Object.assign(globalThis, {
    fetch: async (url: string | URL | Request) =>
      String(url).includes('skies')
        ? new Response(readFileSync('apps/web/src/guide/skies.json'))
        : new Response(null, { status: 404 })
  });
  const root = document.createElement('div');
  root.id = 'app';
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => w },
    clientHeight: { configurable: true, get: () => h }
  });
  document.body.replaceChildren(root);
  const feed = createSampleFeed({ assets, ...options });
  start({
    root,
    feed,
    ground: async look => {
      const sheet = createSheet(sampleLand(assets));
      sheet.look(look);
      return sheet;
    },
    ...(begin ? { begin } : {})
  });
  /* parts that load on their first use are here before the first tap */
  await Promise.all([warmUp(), import('../src/shell/Wide.tsx'), import('../src/relief/Relief.tsx')]);
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 3; i++)
      await new Promise<void>(done => {
        render();
        requestAnimationFrame(() => setTimeout(done, 0));
      });
    exorcise(root);
  };
  await settle();
  return {
    root,
    feed,
    settle,
    async go(...acts) {
      for (const one of acts) {
        act(one);
        await settle();
      }
    }
  };
}

/** Everything wrong with the markup of a screen that a machine can see. */
export function faults(root: HTMLElement): string[] {
  const out: string[] = [];
  const html = root.innerHTML;
  const seen = new Set<string>();
  for (const [bad] of html.matchAll(/(?:NaN|undefined|null|Infinity|\[object \w+\])/g))
    out.push(`${bad} in ${html.slice(Math.max(0, html.indexOf(bad) - 60), html.indexOf(bad) + 30)}`);
  for (const [, d = ''] of html.matchAll(/\sd="([^"]*)"/g))
    if (d && !/^\s*[Mm]/.test(d)) out.push(`a path without a start: ${d.slice(0, 60)}`);
  for (const el of root.querySelectorAll<HTMLElement>('[data-act],[data-key-act]')) {
    const text = el.dataset['act'] ?? el.dataset['keyAct'] ?? '';
    if (!isCommand(text)) out.push(`no command ${text}`);
  }
  for (const el of root.querySelectorAll<HTMLElement>('button,a,[role=button],input,textarea,select')) {
    if (el.closest('[aria-hidden=true]')) continue;
    const name = el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '';
    if (!name && !el.getAttribute('placeholder') && !el.closest('label'))
      out.push(`no name: ${el.outerHTML.slice(0, 120)}`);
  }
  for (const el of root.querySelectorAll('[id]')) {
    if (seen.has(el.id)) out.push(`id twice: ${el.id}`);
    seen.add(el.id);
  }
  for (const el of root.querySelectorAll('button button, button a, a button'))
    out.push(`button in a button: ${el.outerHTML.slice(0, 80)}`);
  return [...new Set(out)];
}
export { S };
