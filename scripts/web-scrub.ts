/**
 * `pnpm scrub:web --axis day --device phone --height lift` on the built site, or pass a v2 address with --url.
 * The layer, height, model and time take link values. The default is tomorrow at Stubai with wind at top of lift.
 * Each leg gives sends since the driver started, events and samples since pointerdown, and the selected slot in local hours.
 * Canvas samples are null when hidden, "empty" for a transparent thumbnail and a pixel hash otherwise. Extra sheets can cover the primary ones.
 * Reading pixels can slow a frame. A held wind field can animate. Forecast time and display latency require separate checks.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import type { CDPSession, Page } from 'playwright';
import { VERSIONS_FILE, type AppVersion } from '../packages/versions/src/index.js';
import { BROWSER_DEVICES, emulateDevice, openBrowser, openSite, SOFTWARE_3D, sunTime } from './built-site.js';

const { values } = parseArgs({
  options: {
    url: { type: 'string' },
    device: { type: 'string', default: 'phone' },
    axis: { type: 'string', default: 'hour' },
    rate: { type: 'string' },
    zoom: { type: 'string', default: '10.6' },
    height: { type: 'string', default: 'lift' },
    layer: { type: 'string', default: 'thermal-top-msl' },
    model: { type: 'string', default: 'auto' },
    time: { type: 'string' },
    wifi: { type: 'boolean' }
  }
});
const { axis, device } = values;
if (axis !== 'hour' && axis !== 'day') throw new Error('Use --axis hour or day');
if (device !== 'phone' && device !== 'desktop') throw new Error('Use --device phone or desktop');
const phone = device === 'phone';
const days = axis === 'day';
const rate = Number(values.rate ?? (days ? 4 : 5));
if (!(rate >= 1 && rate <= 30)) throw new Error('Use --rate 1 to 30 slots per second');
const profile = BROWSER_DEVICES[device];

/** Independent of page rendering. Skip missed moves instead of replaying a backlog. */
async function drag(tools: CDPSession, from: number, to: number, y: number, ms: number) {
  const start = performance.now();
  const sent: { ms: number; x: number }[] = [];
  const pending: Promise<unknown>[] = [];
  function send(phase: 'start' | 'move' | 'end', x: number) {
    sent.push({ ms: performance.now() - start, x });
    if (phone) {
      const type = ({ start: 'touchStart', move: 'touchMove', end: 'touchEnd' } as const)[phase];
      pending.push(tools.send('Input.dispatchTouchEvent', { type, touchPoints: phase === 'end' ? [] : [{ x, y }] }));
    } else {
      const type = ({ start: 'mousePressed', move: 'mouseMoved', end: 'mouseReleased' } as const)[phase];
      pending.push(
        tools.send('Input.dispatchMouseEvent', {
          type,
          x,
          y,
          button: 'left',
          buttons: phase === 'end' ? 0 : 1,
          clickCount: 1
        })
      );
    }
  }
  send('start', from);
  for (;;) {
    await sleep(1000 / 60);
    const elapsed = performance.now() - start;
    if (elapsed >= ms) break;
    send('move', from + ((to - from) * elapsed) / ms);
  }
  send('move', to);
  send('end', to);
  await Promise.all(pending);
  return sent;
}

/** Runs in the browser. Keep readback on a small separate canvas so the map keeps its own rendering context. */
function observe(slider: Element) {
  const sample = document.createElement('canvas');
  sample.width = 32;
  sample.height = 24;
  const { width: w, height: h } = sample;
  const target = sample.getContext('2d', { willReadFrequently: true })!;
  const sheet = (name: string) => {
    const canvas = document.querySelector<HTMLCanvasElement>(`.map-stage canvas[data-sheet="${name}"]`)!;
    if (canvas.hidden) return null;
    target.clearRect(0, 0, w, h);
    target.drawImage(canvas, 0, 0, w, h);
    const pixels = target.getImageData(0, 0, w, h).data;
    if (!pixels.some(Boolean)) return 'empty';
    return pixels.reduce((a, n) => Math.imul(a ^ n, 16777619), 2166136261);
  };
  const pointer: { ms: number; name: string; x: number }[] = [];
  const frames: {
    ms: number;
    slot: number;
    colour: ReturnType<typeof sheet>;
    flow: ReturnType<typeof sheet>;
    extra: number;
  }[] = [];
  let start = 0;
  let request = 0;
  const frame = () => {
    const day = document.querySelector('.days [aria-selected=true]')?.getAttribute('data-key-act')?.split(':')[1];
    const slot = Number(slider.getAttribute('aria-valuenow')) + Number(day ?? 0) * 24;
    const extra = document.querySelectorAll('.map-stage :is([data-sheet=colours], [data-sheet=flow])').length - 2;
    frames.push({ ms: performance.now() - start, slot, colour: sheet('colours'), flow: sheet('flow'), extra });
    request = requestAnimationFrame(frame);
  };
  const names = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const;
  function event(e: PointerEvent) {
    if (e.type === 'pointerdown') {
      start = performance.now();
      request = requestAnimationFrame(frame);
    }
    if (!start) return;
    pointer.push({ ms: performance.now() - start, name: e.type, x: e.clientX });
    if (e.type === 'pointerup' || e.type === 'pointercancel') {
      cancelAnimationFrame(request);
      for (const name of names) removeEventListener(name, event, true);
    }
  }
  for (const name of names) addEventListener(name, event, true);
  return { pointer, frames };
}

async function measure(page: Page, tools: CDPSession, day: number, reverse: boolean) {
  const slider = page
    .locator(phone ? '.hours[data-slide]' : '.weekline-days')
    .filter({ visible: true })
    .first();
  const control = days && phone ? page.locator('.days[data-slide]').filter({ visible: true }).first() : slider;
  const box = await control.boundingBox();
  if (!box) throw new Error('Time bar unavailable');
  const first = Number(await slider.getAttribute('aria-valuemin'));
  const last = Number(await slider.getAttribute('aria-valuemax')) % 24;
  const slots = days ? 3 : 7;
  // Seven days on the wide bar, with a gap between the hour rows (timebar/weekmeasures.ts).
  const gap = 20;
  const dayWidth = phone ? box.width : (box.width - 6 * gap) / 7;
  const step = days ? box.width / 7 : dayWidth / (last - first + 1);
  const shift = phone ? 0 : day * (dayWidth + gap);
  const from = box.x + (days ? (day + 0.5) * step : shift + (9 - first + 0.5) * step);
  const to = from + slots * step;
  if (from < box.x || to >= box.x + box.width) throw new Error('Requested path outside the visible time bar');
  const y = box.y + (days && !phone ? 7 : box.height / 2);
  const trace = await slider.evaluateHandle(observe);
  const sent = await drag(tools, reverse ? to : from, reverse ? from : to, y, (1000 * slots) / rate);
  const { pointer, frames } = await trace.jsonValue();
  await trace.dispose();
  if (pointer.at(-1)?.name !== 'pointerup') throw new Error('Gesture did not finish');
  const changes = (key: 'colour' | 'flow') =>
    frames.filter(
      (f, i) => typeof f[key] === 'number' && typeof frames[i - 1]?.[key] === 'number' && f[key] !== frames[i - 1]![key]
    ).length;
  const selected = [...new Set(frames.map(f => f.slot))];
  const withInk = frames.filter(f => typeof f.colour === 'number' && typeof f.flow === 'number').length;
  return {
    reverse,
    slots,
    rate,
    selected,
    samples: frames.length,
    withInk,
    colourChanges: changes('colour'),
    flowChanges: changes('flow'),
    sent,
    pointer,
    frames
  };
}

const site = await openSite(values.url);
const browser = await openBrowser(SOFTWARE_3D);
try {
  const url = new URL(site.url + '/');
  if (!values.url) {
    const fronts = (await (await fetch(new URL(VERSIONS_FILE, url))).json()) as AppVersion[];
    url.pathname = fronts.find(v => v.name === 'v2')!.path;
  }
  url.search = new URLSearchParams({
    lat: '47.12',
    lon: '11.33',
    z: values.zoom,
    model: values.model,
    layer: values.layer,
    wind: '1',
    wheight: values.height,
    ref: 'msl',
    t: values.time ?? new Date(sunTime(11.33, 1, days ? 12 : 9)).toISOString()
  }).toString();
  const link = phone && !values.wifi ? 'cellular' : 'wifi';
  const page = await browser.newPage({ ...profile.screen, serviceWorkers: 'block' });
  // tsx wraps the functions inside observe in __name.
  await page.addInitScript({ content: 'globalThis.__name = f => f;' });
  await page.addInitScript(type => {
    Object.defineProperty(navigator, 'connection', {
      value: Object.assign(new EventTarget(), { type, saveData: false, effectiveType: '4g' })
    });
    Object.defineProperty(navigator, 'deviceMemory', { value: matchMedia('(pointer: coarse)').matches ? 4 : 8 });
  }, link);
  const tools = await page.context().newCDPSession(page);
  await emulateDevice(tools, profile);
  await page.goto(url.href, { waitUntil: 'commit' });
  for (const sheet of ['colours', 'flow'])
    await page.locator(`.map-stage [data-sheet=${sheet}]:not([hidden])`).first().waitFor({ timeout: 60000 });
  await sleep(1100);
  const day = phone
    ? await page
        .locator('.days[data-slide] [role=tab]')
        .evaluateAll(tabs => tabs.findIndex(tab => tab.getAttribute('aria-selected') === 'true'))
    : Math.floor(Number(await page.locator('.weekline-days').getAttribute('aria-valuenow')) / 24);
  const forward = await measure(page, tools, day, false);
  await sleep(1100);
  const back = await measure(page, tools, day, true);
  console.log(
    JSON.stringify({ url: url.href, version: browser.version(), device, profile, link, axis, forward, back })
  );
  if (forward.selected.length < 2 || back.selected.length < 2) process.exitCode = 1;
} finally {
  await browser.close();
  await site.close();
}
