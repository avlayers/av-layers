// @vitest-environment happy-dom
/** An open app stays on the current version, and its service worker is only on devices that may store it. */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { keepWorker, reloadOnDeploy } from '../src/shell/fresh.ts';

const { happyDOM } = globalThis as unknown as { readonly happyDOM: { setURL(url: string): void } };
const reload = vi.fn();
const answers = new Map<string, () => Response | Promise<Response>>();
const settled = (): Promise<void> => new Promise(done => setTimeout(done, 5));

/** Listeners of `keepWorker` that a test leaves behind. */
let listens: MockInstance<typeof document.addEventListener>;
beforeEach(() => {
  listens = vi.spyOn(document, 'addEventListener');
  vi.spyOn(location, 'reload').mockImplementation(reload);
  vi.stubGlobal('fetch', async (path: string) => answers.get(path)?.() ?? new Response(null, { status: 404 }));
});
afterEach(() => {
  for (const [type, listener] of listens.mock.calls) document.removeEventListener(type, listener);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  sessionStorage.clear();
  localStorage.clear();
  answers.clear();
  reload.mockClear();
});

describe('after a deploy', () => {
  const pageOf = (revision: string): string => `<meta name="build-deployment" content="${revision}">`;
  const serve = (revision: string): void => void answers.set('/v2/', () => new Response(pageOf(revision)));
  const missFile = async (): Promise<number> => {
    dispatchEvent(new Event('vite:preloadError'));
    await settled();
    return reload.mock.calls.length;
  };
  document.head.innerHTML = pageOf('old');
  reloadOnDeploy();
  beforeEach(() => {
    happyDOM.setURL('https://windmark.test/v2/');
  });

  it('reloads once when a file is missing', async () => {
    serve('new');
    expect([await missFile(), await missFile()]).toEqual([1, 1]);
  });
  it('reloads if v2 was removed, because its address then has the page of v1', async () => {
    serve('v1 of a later deploy');
    expect(await missFile()).toBe(1);
  });
  it('does not reload without a newer version, or without a signal', async () => {
    serve('old');
    expect(await missFile()).toBe(0);
    answers.set('/v2/', () => Promise.reject(new TypeError('Failed to fetch')));
    expect(await missFile()).toBe(0);
    serve('new');
    expect(await missFile()).toBe(1);
  });
});

describe('the service worker', () => {
  const [OLD, NEW] = ['active', 'waiting'];
  /** A browser with a worker or without one. */
  function browser(controller: string | null) {
    const waiting = { postMessage: vi.fn() };
    const registration = Object.assign(new EventTarget(), {
      installing: new EventTarget(),
      waiting: null as typeof waiting | null,
      update: vi.fn(async () => {})
    });
    const serviceWorker = Object.assign(new EventTarget(), { controller, register: vi.fn(async () => registration) });
    vi.stubGlobal('navigator', { serviceWorker });
    return { registration, serviceWorker, waiting };
  }
  function display(mode: 'browser' | 'standalone'): void {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes(mode) }));
  }
  function hide(isHidden: boolean): void {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(isHidden);
    document.dispatchEvent(new Event('visibilitychange'));
  }
  const install = async (path = '/', isOff = false): Promise<void> => {
    vi.stubEnv('PROD', true);
    happyDOM.setURL(`https://windmark.test${path}`);
    answers.set('/sw-off.json', () => Response.json({ off: isOff }));
    await keepWorker();
  };

  it('is only for the app at the root of the site', async () => {
    display('standalone');
    const { serviceWorker } = browser(null);
    await install('/v2/');
    expect(serviceWorker.register).not.toHaveBeenCalled();
    await install('/');
    expect(serviceWorker.register).toHaveBeenCalledWith('/sw.js');
  });
  it('is installed for an installed app and on devices that store forecasts, and can be turned off', async () => {
    const isInstalled = async (isOff = false): Promise<boolean> => {
      const { serviceWorker } = browser(null);
      await install('/', isOff);
      return serviceWorker.register.mock.calls.length > 0;
    };
    display('browser');
    expect(await isInstalled()).toBe(false);
    localStorage.setItem('av.packs', '1');
    expect(await isInstalled()).toBe(true);
    expect(await isInstalled(true)).toBe(false);
  });
  it('is replaced while the app is hidden, and the app reloads when it is shown again', async () => {
    display('standalone');
    const { registration, serviceWorker, waiting } = browser(OLD!);
    await install();
    registration.waiting = waiting;
    hide(false);
    expect(waiting.postMessage).not.toHaveBeenCalled();
    hide(true);
    expect(waiting.postMessage).toHaveBeenCalledWith('skip-waiting');
    serviceWorker.controller = NEW!;
    serviceWorker.dispatchEvent(new Event('controllerchange'));
    expect(reload).not.toHaveBeenCalled();
    hide(false);
    expect(reload).toHaveBeenCalledOnce();
  });
  it('does not reload the app for its first worker', async () => {
    display('standalone');
    const { serviceWorker } = browser(null);
    await install();
    serviceWorker.dispatchEvent(new Event('controllerchange'));
    hide(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
