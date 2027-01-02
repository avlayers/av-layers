/** New versions: the service worker, which only some devices have, reloads, which never lose a forecast, and browsers that are too old. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadWithRetry } from '@av/feed';
import { MINUTE_MS } from '@av/air/math';
import { open, pass } from './app.ts';

const { happyDOM } = globalThis as unknown as { readonly happyDOM: { setURL(url: string): void } };
const HOME = location.href;
let copies = 0;
/** The code of a page that has just been opened: a copy of a module with a state of its own. */
const freshly = async <T>(file: string): Promise<T> =>
  (await import(/* @vite-ignore */ `${file}?copy=${++copies}`)) as T;

const reload = vi.fn();
/** Listeners that a page leaves behind. */
let listens: readonly (readonly [EventTarget, string, EventListener])[] = [];
/** The answer of the site to a request for a file. */
let answer: (path: string) => Response;
const pageOf = (revision: string): Response => new Response(`<meta name="build-deployment" content="${revision}">`);
const fail = (): never => {
  throw new TypeError('Failed to fetch');
};
/* A route that an earlier file left open is drawn again at every step of the clock. */
beforeAll(() => open());
beforeEach(() => {
  const added: (readonly [EventTarget, string, EventListener])[] = [];
  for (const target of [document, globalThis]) {
    const { addEventListener } = target;
    vi.spyOn(target, 'addEventListener').mockImplementation((type: string, listener: unknown, options?: unknown) => {
      added.push([target, type, listener as EventListener]);
      addEventListener.call(target, type, listener as EventListener, options as AddEventListenerOptions);
    });
  }
  listens = added;
  vi.spyOn(location, 'reload').mockImplementation(reload);
  vi.stubGlobal('fetch', async (path: string) => answer(path));
  answer = path => (path === '/sw-off.json' ? Response.json({ off: false }) : pageOf('new'));
  happyDOM.setURL('https://windmark.test/');
});
afterEach(() => {
  for (const [target, type, listener] of listens) target.removeEventListener(type, listener);
  sessionStorage.clear();
  localStorage.clear();
  reload.mockClear();
  happyDOM.setURL(HOME);
});

describe('the service worker', () => {
  type Worker = typeof import('../src/shell/worker.ts');
  let now = 0;
  const display = (mode: 'browser' | 'standalone'): void => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes(mode) }));
  };
  beforeEach(() => {
    now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubEnv('PROD', true);
    display('standalone');
  });
  afterEach(async () => {
    const { holdReloads, onReleased } = await import('../src/shell/reload.ts');
    holdReloads(false);
    onReleased(() => {});
  });
  const show = (isShown: boolean): Promise<void> => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(!isShown);
    document.dispatchEvent(new Event('visibilitychange'));
    return pass(50);
  };
  /** A page that is opened in a browser with this worker, or without one. A new version waits if there is an old one. */
  async function page(controller: 'old' | null, type: 'reload' | 'navigate' = 'navigate') {
    const waiting = { postMessage: vi.fn() };
    const registration = Object.assign(new EventTarget(), {
      installing: new EventTarget(),
      waiting: controller && waiting,
      update: vi.fn(async () => {})
    });
    const serviceWorker = Object.assign(new EventTarget(), {
      controller: controller as string | null,
      register: vi.fn(async () => registration),
      getRegistration: vi.fn(async () => registration)
    });
    vi.stubGlobal('navigator', { serviceWorker });
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type } as unknown as PerformanceEntry]);
    const { openNewVersion, keepWorker } = await freshly<Worker>('../src/shell/worker.ts');
    await openNewVersion();
    return {
      keepWorker,
      register: serviceWorker.register,
      /** Whether the new version was told to replace the old one. */
      isTold: () => waiting.postMessage.mock.calls.length > 0,
      /** It does. */
      change() {
        serviceWorker.controller = 'new';
        serviceWorker.dispatchEvent(new Event('controllerchange'));
        return pass(50);
      }
    };
  }
  it('registers on / and /v2* when installed or storing forecasts, skips other paths and when turned off', async () => {
    const isRegistered = async (): Promise<boolean> => {
      const { keepWorker, register } = await page(null);
      await keepWorker();
      if (!register.mock.calls.length) return false;
      expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
      return true;
    };
    expect(await isRegistered()).toBe(true);
    for (const url of [
      'https://windmark.test/v2',
      'https://windmark.test/v2/',
      'https://windmark.test/v2/index.html'
    ]) {
      happyDOM.setURL(url);
      expect(await isRegistered()).toBe(true);
    }
    for (const url of ['https://windmark.test/v1/', 'https://windmark.test/v20/', 'https://windmark.test/other']) {
      happyDOM.setURL(url);
      expect(await isRegistered()).toBe(false);
    }
    happyDOM.setURL('https://windmark.test/');
    display('browser');
    expect(await isRegistered()).toBe(false);
    localStorage.setItem('av.packs', '1');
    expect(await isRegistered()).toBe(true);
    answer = () => Response.json({ off: true });
    expect(await isRegistered()).toBe(false);
  });
  it('trusts only the current controller’s answer about the v2 shell', async () => {
    const worker = () => ({ postMessage: vi.fn() });
    const serviceWorker = Object.assign(new EventTarget(), { controller: worker() });
    vi.stubGlobal('navigator', { ...navigator, serviceWorker });
    const { host } = await freshly<typeof import('../src/shell/offline.ts')>('../src/shell/offline.ts');
    const replace = () => {
      serviceWorker.controller = worker();
      serviceWorker.dispatchEvent(new Event('controllerchange'));
    };
    const reply = () => serviceWorker.controller.postMessage.mock.calls[0]![1][0] as MessagePort;
    serviceWorker.controller.postMessage.mockImplementationOnce(() => {
      throw new DOMException('Redundant', 'InvalidStateError');
    });
    host.watchServing(() => {});
    expect(host.serving()).toBe(false);
    replace();
    const late = reply();
    replace();
    late.postMessage(true);
    await pass(50);
    expect(host.serving()).toBe(false);
    reply().postMessage(true);
    await vi.waitFor(() => expect(host.serving()).toBe(true));
    replace();
    expect(host.serving()).toBe(false);
    host.watchServing(null);
    replace();
    expect(serviceWorker.controller.postMessage).not.toHaveBeenCalled();
  });
  it('runs the update and reload lifecycle on /v2/', async () => {
    happyDOM.setURL('https://windmark.test/v2/');
    const { keepWorker, isTold, change } = await page('old');
    await keepWorker();
    now = MINUTE_MS;
    await show(false);
    expect(isTold()).toBe(true);
    await change();
    expect(reload).not.toHaveBeenCalled();
    await show(true);
    expect(reload).toHaveBeenCalledOnce();
  });
  it('replaces the old one while the app is hidden, and the app reloads when it is shown again', async () => {
    const { keepWorker, isTold, change } = await page('old');
    await keepWorker();
    now = MINUTE_MS;
    await show(true);
    expect(isTold()).toBe(false);
    await show(false);
    expect(isTold()).toBe(true);
    await change();
    expect(reload).not.toHaveBeenCalled();
    await show(true);
    expect(reload).toHaveBeenCalledOnce();
  });
  it('waits while an offline area downloads', async () => {
    const { holdReloads } = await import('../src/shell/reload.ts');
    const { keepWorker, change } = await page('old');
    await keepWorker();
    now = MINUTE_MS;
    await show(false);
    await change();
    holdReloads(true);
    await show(true);
    expect(reload).not.toHaveBeenCalled();
    holdReloads(false);
    await show(false);
    await show(true);
    expect(reload).toHaveBeenCalledOnce();
  });
  it('replaces the old one once a download that held it ends while the app stays hidden', async () => {
    const { holdReloads } = await import('../src/shell/reload.ts');
    const { keepWorker, isTold } = await page('old');
    holdReloads(true);
    await keepWorker();
    await show(false);
    expect(isTold()).toBe(false);
    holdReloads(false);
    expect(isTold()).toBe(true);
  });
  it('waits in a tab of the browser, and while the page is being left', async () => {
    const left = await page('old');
    await left.keepWorker();
    dispatchEvent(new Event('pagehide'));
    await show(false);
    expect(left.isTold()).toBe(false);
    dispatchEvent(new Event('pageshow'));
    display('browser');
    const tab = await page('old');
    await tab.keepWorker();
    await show(false);
    expect(tab.isTold()).toBe(false);
  });
  it('is opened by a reload at once, also without a signal', async () => {
    const { isTold, change } = await page('old', 'reload');
    expect(isTold()).toBe(true);
    answer = fail;
    now = 200;
    await change();
    expect(reload).toHaveBeenCalledOnce();
  });
  it('leaves the forecast on the screen of an app in use, and while the site does not answer', async () => {
    const { change } = await page('old', 'reload');
    now = 6000;
    await change();
    expect(reload).not.toHaveBeenCalled();
    answer = fail;
    await show(false);
    await show(true);
    expect(reload).not.toHaveBeenCalled();
    answer = () => pageOf('new');
    await show(false);
    await show(true);
    expect(reload).toHaveBeenCalledOnce();
  });
  describe('that is old, when a file is missing after a deploy', () => {
    type State = 'installing' | 'installed' | 'redundant';
    /** An app opened a while ago: the site has deleted its files, and a new worker is being installed. */
    type Missing = Awaited<ReturnType<typeof missing>>;
    async function missing(state: State | null = 'installing', before = (_: EventTarget): unknown => 0) {
      const next = Object.assign(new EventTarget(), { state, postMessage: vi.fn() });
      const registration = {
        installing: null as typeof next | null,
        waiting: null as typeof next | null,
        update: vi.fn()
      };
      registration.update.mockImplementation(async () => {
        registration.installing = state ? next : null;
      });
      const serviceWorker = Object.assign(new EventTarget(), {
        controller: 'old',
        getRegistration: async () => registration
      });
      next.postMessage.mockImplementation(() => serviceWorker.dispatchEvent(new Event('controllerchange')));
      vi.stubGlobal('navigator', { serviceWorker });
      document.head.innerHTML = '<meta name="build-deployment" content="old">';
      const { openNewVersion, takeNewVersion } = await freshly<Worker>('../src/shell/worker.ts');
      await openNewVersion();
      now = MINUTE_MS;
      before(serviceWorker);
      (await freshly<typeof import('../src/shell/fresh.ts')>('../src/shell/fresh.ts')).reloadOnDeploy(takeNewVersion);
      dispatchEvent(new Event('vite:preloadError'));
      await pass(50);
      return {
        next,
        update: registration.update,
        become(to: State) {
          next.state = to;
          if (to === 'installed') [registration.installing, registration.waiting] = [null, next];
          next.dispatchEvent(new Event('statechange'));
          return pass(50);
        }
      };
    }
    it('reloads once the new version is stored and in charge, as the old one would answer with its own page', async () => {
      const { next, update, become } = await missing();
      expect(update).toHaveBeenCalledOnce();
      expect(reload).not.toHaveBeenCalled();
      await become('installed');
      expect(next.postMessage).toHaveBeenCalledWith('skip-waiting');
      expect(reload).toHaveBeenCalledOnce();
    });
    it.each([
      ['is not stored', async ({ become }: Missing) => become('redundant')],
      ['is not found', async () => {}],
      [
        'is refused by another window',
        async ({ next, become }: Missing) => {
          next.postMessage.mockReset();
          await become('installed');
        }
      ],
      [
        'waits for a download',
        async ({ become }: Missing) => {
          (await import('../src/shell/reload.ts')).holdReloads(true);
          await become('installed');
        }
      ],
      [
        'is stored too late',
        async ({ next, become }: Missing) => {
          await pass(30_000, 1000);
          await become('installed');
          expect(next.postMessage).not.toHaveBeenCalled();
        }
      ]
    ])('keeps the page and its forecast when the new version %s', async (name, then) => {
      await then(await missing(name === 'is not found' ? null : 'installing'));
      await pass(30_000, 1000);
      expect(reload).not.toHaveBeenCalled();
    });
    it('reloads at once when the new version is in charge already', async () => {
      const { update } = await missing(null, worker => worker.dispatchEvent(new Event('controllerchange')));
      expect(update).not.toHaveBeenCalled();
      expect(reload).toHaveBeenCalledOnce();
    });
  });
  it('that is the first one does not reload the app', async () => {
    const { keepWorker, change } = await page(null);
    await keepWorker();
    await change();
    await show(true);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('a file that is missing after a deploy', () => {
  type Fresh = typeof import('../src/shell/fresh.ts');
  const reloads = async (): Promise<number> => {
    dispatchEvent(new Event('vite:preloadError'));
    await pass(50);
    return reload.mock.calls.length;
  };
  beforeEach(async () => {
    document.head.innerHTML = '<meta name="build-deployment" content="old">';
    (await freshly<Fresh>('../src/shell/fresh.ts')).reloadOnDeploy();
  });
  it('waits while an offline area downloads', async () => {
    const { holdReloads } = await import('../src/shell/reload.ts');
    answer = () => pageOf('new');
    holdReloads(true);
    expect(await reloads()).toBe(0);
    holdReloads(false);
    expect(await reloads()).toBe(1);
  });
  it('reloads the page once if the site has another version', async () => {
    answer = () => pageOf('old');
    expect(await reloads()).toBe(0);
    answer = fail;
    expect(await reloads()).toBe(0);
    answer = () => pageOf('new');
    expect([await reloads(), await reloads()]).toEqual([1, 1]);
  });
});

it('a page without one of its parts is reloaded when the device is online again and the site answers', async () => {
  let isThere = false;
  const part = loadWithRetry(async () => (isThere ? null : fail()));
  (await freshly<typeof import('../src/shell/minute.ts')>('../src/shell/minute.ts')).keepTime(new Promise(() => {}));
  const reloads = [];
  for (const site of [fail, () => new Response(null, { status: 502 }), () => pageOf('old')]) {
    answer = site;
    dispatchEvent(new Event('online'));
    await pass(50);
    reloads.push(reload.mock.calls.length);
  }
  expect(reloads).toEqual([0, 0, 1]);
  isThere = true;
  await pass(MINUTE_MS, 1000);
  await part;
});

it('a browser that is too old says so, instead of loading for ever', async () => {
  const page = Object.assign(document.createElement('div'), { id: 'app' });
  /* the page keeps more than its root in the body, such as the text of a long press */
  const kept = [...document.body.childNodes];
  document.body.replaceChildren(page);
  vi.stubGlobal('AbortSignal', class {});
  await freshly('../src/main.ts');
  document.body.replaceChildren(...kept);
  expect(page.textContent).toBe('Browser too old');
});
