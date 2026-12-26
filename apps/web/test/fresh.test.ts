// @vitest-environment happy-dom
/** An open app stays on the current version. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { define } from '../src/core/run.ts';
import { reloadOnDeploy } from '../src/shell/fresh.ts';
import { keepTime } from '../src/shell/minute.ts';

vi.mock('@av/feed', async original => ({
  ...(await original<typeof import('@av/feed')>()),
  hasMissingParts: () => true
}));

const { happyDOM } = globalThis as unknown as { readonly happyDOM: { setURL(url: string): void } };
const reload = vi.fn();
/** The answer of the server for the page. */
let page: () => Response | Promise<Response>;
const pageOf = (revision: string): string => `<meta name="build-deployment" content="${revision}">`;
const serve = (revision: string): void => {
  page = () => new Response(pageOf(revision));
};
/** The number of reloads after an event. */
const after = async (event: string): Promise<number> => {
  dispatchEvent(new Event(event));
  await new Promise(done => setTimeout(done, 5));
  return reload.mock.calls.length;
};
const missFile = (): Promise<number> => after('vite:preloadError');
document.head.innerHTML = pageOf('old');
reloadOnDeploy();
beforeEach(() => {
  happyDOM.setURL('https://windmark.test/v2/');
  vi.spyOn(location, 'reload').mockImplementation(reload);
  vi.stubGlobal('fetch', async (path: string) => (path === '/v2/' ? page() : new Response(null, { status: 404 })));
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  reload.mockClear();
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
  page = () => Promise.reject(new TypeError('Failed to fetch'));
  expect(await missFile()).toBe(0);
  serve('new');
  expect(await missFile()).toBe(1);
});
it('reloads a page without one of its parts once the site answers, and stays while there is only a network', async () => {
  const retry = vi.fn();
  define({ retry });
  keepTime(new Promise(() => {}));
  page = () => Promise.reject(new TypeError('Failed to fetch'));
  expect(await after('online')).toBe(0);
  page = () => new Response(null, { status: 502 });
  expect(await after('online')).toBe(0);
  serve('old');
  expect(await after('online')).toBe(1);
  expect(retry).toHaveBeenCalledTimes(3);
});
