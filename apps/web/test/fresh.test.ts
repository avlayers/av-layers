// @vitest-environment happy-dom
/** An open app stays on the current version. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reloadOnDeploy } from '../src/shell/fresh.ts';

const { happyDOM } = globalThis as unknown as { readonly happyDOM: { setURL(url: string): void } };
const reload = vi.fn();
/** The answer of the server for the page. */
let page: () => Response | Promise<Response>;
const pageOf = (revision: string): string => `<meta name="build-deployment" content="${revision}">`;
const serve = (revision: string): void => {
  page = () => new Response(pageOf(revision));
};
const missFile = async (): Promise<number> => {
  dispatchEvent(new Event('vite:preloadError'));
  await new Promise(done => setTimeout(done, 5));
  return reload.mock.calls.length;
};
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
