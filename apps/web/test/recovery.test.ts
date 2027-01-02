/** Late or rejected work must not leave a misleading forecast, position or confirmation. */
import { expect, it, onTestFinished, vi } from 'vitest';
import { restore } from '@av/state/store';
import { LOADING, ready } from '@av/feed';
import { VIEW_KEY } from '@av/versions';
import { writeLink } from '@av/state/link';
import { distance, placeId, xy } from '@av/pilot';
import { actText, clockNow, momentText, msOf, S } from '@av/state/testing';
import { glideNow } from '../src/glide/model.ts';
import { reportLink } from '../src/pages/settings/report.ts';
import * as texts from '../src/share/text/index.ts';
import { launchText } from '../src/share/text/launch.ts';
import { routeText } from '../src/share/text/route.ts';
import { linkTo } from '../src/share/send.ts';
import { writeBack } from '../src/shell/writeback.ts';
import {
  barsNow,
  changed,
  DESKTOP,
  feed,
  resize,
  find,
  go,
  headText,
  open,
  pass,
  press,
  root,
  said,
  settle,
  tap,
  use
} from './app.ts';
import { calmWeek } from './weather.ts';

it('leaves no pending save or storage listener on the next page', async () => {
  await open('open:elfer');
  const getItem = vi.fn(() => null);
  const stop = writeBack(root, { getItem, setItem: vi.fn(), removeItem: vi.fn() });
  actText('save');
  stop();
  dispatchEvent(new StorageEvent('storage', { key: 'wm.pilot.v1' }));
  dispatchEvent(new Event('pagehide'));
  await go('later:1');
  root.dispatchEvent(new Event('wheel'));
  await pass(500);
  expect(getItem).not.toHaveBeenCalled();
});

it('saves a page hidden before any command, and leaves its address without the link writer', async () => {
  await open('open:elfer');
  const setItem = vi.fn();
  const store = { getItem: () => null, setItem, removeItem: vi.fn() };
  /* the storage module keeps the wipe marker that an earlier test in this worker restored */
  restore(store, { language: 'de-AT', zone: 'Europe/Vienna', now: 0 });
  setItem.mockClear();
  onTestFinished(writeBack(root, store));
  const address = location.search;
  S.map.x += 500;
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  hidden.mockRestore();
  document.dispatchEvent(new Event('visibilitychange'));
  expect(setItem).toHaveBeenCalledWith(VIEW_KEY, expect.any(String));
  expect(location.search).toBe(address);
});

it.each(['button', 'keyboard', 'route'].flatMap(via => [true, false].map(pending => ({ via, pending }))))(
  'uses the selected pin via $via, pending=$pending',
  async ({ via, pending }) => {
    const at = xy(47.10724, 11.20593);
    if (pending) use(changed({ spot: () => LOADING }));
    resize(DESKTOP);
    await open('?lat=47.10&lon=11.30&z=11&site=47.10724,11.20593');
    expect(!!S.requested).toBe(pending);
    if (via === 'keyboard') await press('g');
    else if (via === 'route') await go('route');
    else await tap('[data-act=glide]');
    const start = () => (via === 'route' ? S.route.points[0] : S.glide.from?.at);
    expect(distance(start()!, at)).toBeLessThan(1);
    use(feed);
    await settle();
    expect(distance(start()!, at)).toBeLessThan(1);
    if (via !== 'route') {
      expect(S.glide.startHeight).toBe(10);
      expect(new URLSearchParams(writeLink(S, clockNow())).get('glide')).toContain('11.2059');
    }
  }
);

it.each([false, true])('settles a pending launch height without replacing an edit (edited=%s)', async edited => {
  use(changed({ launches: () => LOADING }));
  await open('?site=47.09860,11.32430', 'glide');
  expect(S.glide.from).toBeTruthy();
  if (edited) await go('dial:startHeight,3');
  const height = edited ? S.glide.startHeight : 10;
  if (!edited) expect(linkTo({})).toBeNull();
  use(feed);
  await settle();
  expect(S.glide.startHeight).toBe(height);
  expect(new URLSearchParams(writeLink(S, clockNow())).get('glidePolar')?.split(',')[2]).toBe(String(height));
});

it.each(['neighbour', 'closure', 'sectors'])('refreshes launch restrictions on reopening Glide (%s)', async update => {
  const same = update !== 'neighbour';
  const reversed = update === 'sectors';
  const wind = calmWeek({ speed: 12 });
  use(wind);
  await open('open:elfer', 'glide', 'tap:195912,129480', 'dial:startHeight,3');
  const { goal, startHeight } = S.glide;
  const original = S.site!;
  const { lon } = original;
  const lat = original.lat + (same ? 0 : 0.0001);
  const site = placeId({ lat, lon });
  const launch = reversed
    ? { ...original, faces: 225, sectors: [0, 0, 0, 0, 1, 2, 1, 0] as const }
    : { ...original, lat, at: xy(lat, lon), id: same ? original.id : site, closed: true };
  use(changed({ launches: () => ready(same ? [launch] : [original, launch]) }, wind));
  // The old glide can still draw on the new feed before the pilot reopens the launch.
  await settle();
  await go('leave', `?site=${site}`, 'glide');
  expect(headText()).toContain(reversed ? 'No-go, Tailwind' : 'No-go, Closed to PG');
  expect(glideNow()?.start.spot).toEqual(launch);
  expect(barsNow().some(bar => bar.verdict === 'ok')).toBe(false);
  expect(new URLSearchParams(writeLink(S, clockNow())).get('glide')).toBe(site);
  expect([S.glide.goal, S.glide.startHeight]).toEqual(same ? [goal, startHeight] : [null, 10]);
});

function locate() {
  const requests: { ok: PositionCallback; fail: PositionErrorCallback }[] = [];
  const geolocation = {
    getCurrentPosition(ok: PositionCallback, fail: PositionErrorCallback) {
      requests.push({ ok, fail });
    }
  };
  vi.stubGlobal('navigator', { geolocation });
  return requests;
}
const fix = (latitude: number, longitude: number) =>
  ({ coords: { latitude, longitude }, timestamp: Date.now() }) as GeolocationPosition;
const centre = () => [S.map.x, S.map.y];
it.each([0, 1000])('keeps an accepted GPS fix in the address and saved view after %i ms', async delay => {
  const requests = locate();
  await open();
  localStorage.clear();
  onTestFinished(() => localStorage.clear());
  restore(localStorage, { language: 'de-AT', zone: 'Europe/Vienna', now: 0 });
  onTestFinished(writeBack(root, localStorage));
  await tap('[data-act=near]');
  await pass(delay);
  requests[0]!.ok(fix(47.3, 11.47));
  await pass(2000);
  expect(centre()).toEqual(xy(47.3, 11.47));
  const query = new URLSearchParams(location.search);
  expect([query.get('lat'), query.get('lon')]).toEqual(['47.3000', '11.4700']);
  await open();
  restore(localStorage, { language: 'de-AT', zone: 'Europe/Vienna', now: 0 });
  expect(centre()).toEqual(xy(47.3, 11.47));
});
it('ignores yesterday’s fix and does not take back the map after a pan', async () => {
  const requests = locate();
  await open();
  const before = centre();
  S.me = { at: xy(47.5, 11.2), ms: Date.now() - 23 * 3600000 };
  await go('near');
  expect(centre()).toEqual(before);
  await press('ArrowRight', { shiftKey: true });
  const after = centre();
  expect(after).not.toEqual(before);
  requests[0]!.ok(fix(47, 11));
  await settle();
  expect(centre()).toEqual(after);
  expect(S.me.at).toEqual(xy(47, 11));
});
it('ignores superseded fixes and surfaces a denied request', async () => {
  const requests = locate();
  await open('near', 'near');
  requests[1]!.ok(fix(47.2, 11.4));
  requests[0]!.ok(fix(46, 12));
  await settle();
  expect(S.me?.at).toEqual(xy(47.2, 11.4));
  expect(centre()).toEqual(S.me?.at);
  await go('near');
  requests[2]!.fail({} as GeolocationPositionError);
  expect(S.message?.words).toBe('Location unavailable');
});
it('omits private names and the browser URL from a current problem report', async () => {
  await open('open:elfer', 'later:1');
  const draft = decodeURIComponent(reportLink());
  expect(draft).toContain(momentText(msOf(S.t)));
  expect(draft).not.toContain(S.site!.name);
  expect(draft).not.toContain(location.href);
});
it('sends the displayed departure with its link and forecast even if the pilot moves on immediately', async () => {
  const share = vi.fn(async () => {});
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { share, clipboard: { writeText } });
  await open('route', 'route-load:stubai');
  const shown = routeText()!;
  const make = vi.spyOn(texts, 'textNow');
  await go('show:share');
  const url = linkTo({ sent: Date.now() });
  await tap('[aria-label="Copy link"]');
  expect(writeText).toHaveBeenCalledWith(url);
  find('[aria-label="Send link and forecast"]').click();
  actText('shut');
  actText('later:2');
  await settle();
  expect(linkTo({ sent: Date.now() })).not.toBe(url);
  expect(share).toHaveBeenCalledWith({ title: 'Windmark', text: shown, url });
  expect(make).toHaveBeenCalledOnce();
});
it.each([
  ['a feed refresh', () => vi.spyOn(texts, 'textNow').mockResolvedValueOnce(undefined)],
  ['failed words', () => vi.spyOn(texts, 'textNow').mockRejectedValueOnce(new Error('chunk failed'))]
])('clears a stale forecast after %s and can still send just the link', async (_, words) => {
  const share = vi.fn(async () => {});
  vi.stubGlobal('navigator', { share });
  await open('open:elfer', 'show:share');
  const send = find('[aria-label="Send link and forecast"]');
  send.focus();
  words();
  use(changed({}));
  await settle();
  expect(document.activeElement).toBe(send);
  const url = linkTo({ sent: Date.now() });
  send.click();
  await settle();
  expect(share).toHaveBeenCalledWith({ title: 'Windmark', text: 'Windmark', url });
});
it('copies the link when the share sheet fails to open, but leaves the clipboard alone on cancel', async () => {
  const share = vi
    .fn()
    .mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'))
    .mockRejectedValueOnce(new Error('Denied'));
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { share, clipboard: { writeText } });
  await open('open:elfer', 'show:share');
  await tap('[aria-label="Send link and forecast"]');
  expect(writeText).not.toHaveBeenCalled();
  await tap('[aria-label="Send link and forecast"]');
  expect(writeText).toHaveBeenCalledWith(linkTo({ sent: Date.now() }));
});
it.each(['time', 'feed'])('never sends the words of an older view after a %s change', async change => {
  const share = vi.fn(async (_: ShareData) => {});
  vi.stubGlobal('navigator', { share });
  await open('open:elfer', 'show:share');
  let release!: (value: string) => void;
  const delayed = new Promise<string>(resolve => {
    release = resolve;
  });
  vi.spyOn(texts, 'textNow').mockReturnValueOnce(delayed);
  if (change === 'time') await go('later:1');
  else {
    use(changed({}));
    await settle();
  }
  await go('later:1');
  release('Old words');
  await settle();
  await tap('[aria-label="Send link and forecast"]');
  expect(share.mock.calls.at(-1)?.[0]).toMatchObject({ text: launchText(S.site!, S.t) });
});
function delayedWrite() {
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((_, fail) => {
    reject = fail;
  });
  return { promise, reject };
}
it('does not replace a newer clipboard value with a late share fallback', async () => {
  const pending = delayedWrite();
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { share: () => pending.promise, clipboard: { writeText } });
  await open('open:elfer', 'show:share');
  await tap('[aria-label="Send link and forecast"]');
  await tap('[aria-label="Copy link"]');
  pending.reject(new Error('denied'));
  await settle();
  expect(writeText).toHaveBeenCalledTimes(1);
});
it('drops a rejected clipboard write after leaving the original place', async () => {
  const pending = delayedWrite();
  vi.stubGlobal('navigator', { clipboard: { writeText: () => pending.promise } });
  await open('open:elfer', 'show:share');
  await tap('[aria-label="Copy link"]');
  await go('shut', 'open:kreuzjoch');
  pending.reject(new Error('denied'));
  await settle();
  expect(S.site?.id).toBe('kreuzjoch');
  expect(document.querySelector('dialog[open]')).toBeNull();
});
it('does not prompt after leaving and reopening Export while a copy is pending', async () => {
  const pending = delayedWrite();
  const writeText = vi.fn(() => pending.promise);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  await open('route', 'route-load:stubai', 'route-page:send', 'route-copy');
  expect(writeText).toHaveBeenCalledOnce();
  await go('route-page:saved', 'route-page:send');
  pending.reject(new Error('denied'));
  await settle();
  expect(document.querySelector('dialog[open]')).toBeNull();
});
it('does not reopen manual copy for an older request on the same page', async () => {
  const pending = delayedWrite();
  const writeText = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  await open('open:elfer', 'show:share');
  await tap('[aria-label="Copy link"]');
  await tap('[aria-label="Copy link"]');
  pending.reject(new Error('denied'));
  await settle();
  expect(writeText).toHaveBeenCalledTimes(2);
  expect(document.querySelector('dialog[open]')).toBeNull();
});
it.each([
  undefined,
  {
    writeText: async () => {
      throw new Error('denied');
    }
  }
])('offers the original coordinates for manual copying', async clipboard => {
  vi.stubGlobal('navigator', { clipboard });
  await open('route', 'route-load:stubai', 'route-copy');
  const field = document.querySelector('dialog[open] textarea');
  expect(field).toBeInstanceOf(HTMLTextAreaElement);
  if (field instanceof HTMLTextAreaElement) {
    expect(field.value.split('\n')).toHaveLength(S.route.points.length);
    expect(field.selectionEnd).toBe(field.value.length);
  }
  document.querySelector<HTMLDialogElement>('dialog[open]')?.close();
  await settle();
});
it('acknowledges only the request to download a route', async () => {
  vi.stubGlobal('navigator', {});
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await open('route', 'route-load:stubai', 'route-file:gpx');
  expect(said.at(-1)?.words).toContain('Download requested');
});
