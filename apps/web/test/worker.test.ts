// @vitest-environment happy-dom
/** The service worker: only on devices that may store it, and replaced without the pilot noticing. */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { MINUTE_MS } from '@av/sky/math';

const { happyDOM } = globalThis as unknown as { readonly happyDOM: { setURL(url: string): void } };
const [OLD, NEW] = ['old worker', 'new worker'] as const;
const reload = vi.fn();
/** Listeners that a test leaves behind. */
let listens: readonly (readonly [EventTarget, MockInstance<EventTarget['addEventListener']>])[];

/** A browser with this worker, or without one. */
function browser(controller: string | null) {
  const waiting = { postMessage: vi.fn() };
  const registration = Object.assign(new EventTarget(), {
    installing: new EventTarget(),
    waiting: null as typeof waiting | null,
    update: vi.fn(async () => {})
  });
  const serviceWorker = Object.assign(new EventTarget(), {
    controller,
    register: vi.fn(async () => registration),
    getRegistration: vi.fn(async () => registration)
  });
  vi.stubGlobal('navigator', { serviceWorker });
  return {
    registration,
    serviceWorker,
    waiting,
    /** The new worker replaces the old one. */
    change() {
      serviceWorker.controller = NEW;
      serviceWorker.dispatchEvent(new Event('controllerchange'));
    }
  };
}
const display = (mode: 'browser' | 'standalone'): void => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes(mode) }));
};
function hide(isHidden: boolean): void {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(isHidden);
  document.dispatchEvent(new Event('visibilitychange'));
}
/** The code of a page that has just been opened. */
async function openPage() {
  vi.resetModules();
  now = 0;
  return import('../src/shell/worker.ts');
}
let isOff = false;
/** The site answers. */
let isReached = true;
/** Time since the page was opened, ms. */
let now = 0;
const answer = async (path: string): Promise<Response> => {
  if (!isReached) throw new TypeError('Failed to fetch');
  return path === '/sw-off.json' ? Response.json({ off: isOff }) : new Response('<title>Windmark</title>');
};
beforeEach(() => {
  listens = [document, globalThis].map(target => [target, vi.spyOn(target, 'addEventListener')] as const);
  vi.spyOn(location, 'reload').mockImplementation(reload);
  vi.stubGlobal('fetch', answer);
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubEnv('PROD', true);
  happyDOM.setURL('https://windmark.test/');
  display('standalone');
});
afterEach(() => {
  for (const [target, spy] of listens)
    for (const [type, listener] of spy.mock.calls) target.removeEventListener(type, listener);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  reload.mockClear();
  isOff = false;
  isReached = true;
});

describe('the first worker', () => {
  it('is only for the app at the root of the site', async () => {
    const { keepWorker } = await openPage();
    const { serviceWorker } = browser(null);
    happyDOM.setURL('https://windmark.test/v2/');
    await keepWorker();
    expect(serviceWorker.register).not.toHaveBeenCalled();
    happyDOM.setURL('https://windmark.test/');
    await keepWorker();
    expect(serviceWorker.register).toHaveBeenCalledWith('/sw.js');
  });
  it('is installed for an installed app and on devices that store forecasts, and can be turned off', async () => {
    const { keepWorker } = await openPage();
    const isInstalled = async (): Promise<boolean> => {
      const { serviceWorker } = browser(null);
      await keepWorker();
      return serviceWorker.register.mock.calls.length > 0;
    };
    display('browser');
    expect(await isInstalled()).toBe(false);
    localStorage.setItem('av.packs', '1');
    expect(await isInstalled()).toBe(true);
    isOff = true;
    expect(await isInstalled()).toBe(false);
  });
  it('does not reload the app', async () => {
    const { openNewVersion, keepWorker } = await openPage();
    const { change } = browser(null);
    await openNewVersion();
    await keepWorker();
    change();
    hide(false);
    await new Promise(done => setTimeout(done, 5));
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('a new worker', () => {
  /** A page that was opened, with a new version on the phone. */
  async function open(type: 'reload' | 'navigate' = 'navigate') {
    const { openNewVersion, keepWorker } = await openPage();
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type } as unknown as PerformanceEntry]);
    const own = browser(OLD);
    own.registration.waiting = own.waiting;
    await openNewVersion();
    return { ...own, keepWorker };
  }
  /** What waits for the answer of the site. */
  const settle = (): Promise<void> => new Promise(done => setTimeout(done, 5));
  it('replaces the old one while the app is hidden, and the app reloads when it is shown again', async () => {
    const { waiting, change, keepWorker } = await open();
    await keepWorker();
    now = MINUTE_MS;
    hide(false);
    expect(waiting.postMessage).not.toHaveBeenCalled();
    hide(true);
    expect(waiting.postMessage).toHaveBeenCalledWith('skip-waiting');
    change();
    await settle();
    expect(reload).not.toHaveBeenCalled();
    hide(false);
    await settle();
    expect(reload).toHaveBeenCalledOnce();
  });
  it('waits for a reload in a tab of the browser', async () => {
    const { waiting, keepWorker } = await open();
    display('browser');
    await keepWorker();
    hide(true);
    expect(waiting.postMessage).not.toHaveBeenCalled();
  });
  it('leaves the forecast on the screen while the site does not answer, and tries again when the app is shown', async () => {
    const { change } = await open();
    now = MINUTE_MS;
    hide(true);
    change();
    isReached = false;
    hide(false);
    await settle();
    expect(reload).not.toHaveBeenCalled();
    isReached = true;
    hide(true);
    hide(false);
    await settle();
    expect(reload).toHaveBeenCalledOnce();
  });
  it('waits if the page is hidden because it is left, until it is shown again', async () => {
    const { waiting, keepWorker } = await open();
    await keepWorker();
    dispatchEvent(new Event('pagehide'));
    hide(true);
    expect(waiting.postMessage).not.toHaveBeenCalled();
    dispatchEvent(new Event('pageshow'));
    hide(true);
    expect(waiting.postMessage).toHaveBeenCalledOnce();
  });
  it('is opened by a reload at once, also without a signal', async () => {
    const { waiting: left } = await open('navigate');
    const { waiting, change } = await open('reload');
    expect([left, waiting].map(({ postMessage }) => postMessage.mock.calls.length)).toEqual([0, 1]);
    isReached = false;
    now = 200;
    change();
    expect(reload).toHaveBeenCalledOnce();
  });
  it('does not reload an app that is in use, only when it is shown again', async () => {
    const { change } = await open('reload');
    now = 6000;
    change();
    await settle();
    expect(reload).not.toHaveBeenCalled();
    hide(true);
    hide(false);
    await settle();
    expect(reload).toHaveBeenCalledOnce();
  });
  it('is also opened if the app hears of it just after it is shown', async () => {
    const { change } = await open();
    now = MINUTE_MS;
    hide(true);
    hide(false);
    now += 300;
    change();
    await settle();
    expect(reload).toHaveBeenCalledOnce();
  });
});
