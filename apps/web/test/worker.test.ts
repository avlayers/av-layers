// @vitest-environment happy-dom
/** The service worker: only on devices that may store it, and replaced without the pilot noticing. */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { adoptOnReload, keepWorker } from '../src/shell/worker.ts';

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
let isOff = false;
beforeEach(() => {
  listens = [document, globalThis].map(target => [target, vi.spyOn(target, 'addEventListener')] as const);
  vi.spyOn(location, 'reload').mockImplementation(reload);
  vi.stubGlobal('fetch', async () => Response.json({ off: isOff }));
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
  reload.mockClear();
  isOff = false;
});

describe('the first worker', () => {
  it('is only for the app at the root of the site', async () => {
    const { serviceWorker } = browser(null);
    happyDOM.setURL('https://windmark.test/v2/');
    await keepWorker();
    expect(serviceWorker.register).not.toHaveBeenCalled();
    happyDOM.setURL('https://windmark.test/');
    await keepWorker();
    expect(serviceWorker.register).toHaveBeenCalledWith('/sw.js');
  });
  it('is installed for an installed app and on devices that store forecasts, and can be turned off', async () => {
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
    const { change } = browser(null);
    await keepWorker();
    change();
    hide(false);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('a new worker', () => {
  it('replaces the old one while the app is hidden, and the app reloads when it is shown again', async () => {
    const { registration, waiting, change } = browser(OLD);
    await keepWorker();
    registration.waiting = waiting;
    hide(false);
    expect(waiting.postMessage).not.toHaveBeenCalled();
    hide(true);
    expect(waiting.postMessage).toHaveBeenCalledWith('skip-waiting');
    change();
    expect(reload).not.toHaveBeenCalled();
    hide(false);
    expect(reload).toHaveBeenCalledOnce();
  });
  it('waits if the page is hidden because it is left, until it is shown again', async () => {
    const { registration, waiting } = browser(OLD);
    await keepWorker();
    registration.waiting = waiting;
    dispatchEvent(new Event('pagehide'));
    hide(true);
    expect(waiting.postMessage).not.toHaveBeenCalled();
    dispatchEvent(new Event('pageshow'));
    hide(true);
    expect(waiting.postMessage).toHaveBeenCalledOnce();
  });
  it('is opened by a reload at once, but does not reload an app that is in use', async () => {
    const navigation = vi.spyOn(performance, 'getEntriesByType');
    const open = async (type: 'reload' | 'navigate') => {
      navigation.mockReturnValue([{ type } as unknown as PerformanceEntry]);
      const own = browser(OLD);
      own.registration.waiting = own.waiting;
      await adoptOnReload();
      return own;
    };
    const { waiting: left } = await open('navigate');
    const { waiting, change } = await open('reload');
    expect([left, waiting].map(({ postMessage }) => postMessage.mock.calls.length)).toEqual([0, 1]);
    vi.spyOn(performance, 'now').mockReturnValue(200);
    change();
    expect(reload).toHaveBeenCalledOnce();
    /* another window had the old version for a while */
    const { change: late } = await open('reload');
    vi.spyOn(performance, 'now').mockReturnValue(60_000);
    late();
    expect(reload).toHaveBeenCalledOnce();
  });
});
