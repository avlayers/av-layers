/** Late or rejected work must not leave a misleading picture, position or confirmation. */
import { expect, it, vi } from 'vitest';
import { blank, LOADING } from '@av/feed';
import { xy } from '@av/pilot';
import { actText, momentText, msOf, S } from '@av/state';
import { reportLink } from '../src/pages/settings/report.ts';
import * as shots from '../src/share/shot/index.ts';
import { routeShot } from '../src/share/shot/route.ts';
import * as pictures from '../src/share/shot/png.ts';
import { linkTo } from '../src/share/send.ts';
import { writeBack } from '../src/shell/writeback.ts';
import { changed, feed, find, go, has, open, pass, press, root, said, settle, tap, use } from './app.ts';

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
it('sends the displayed departure with its link and image even if the pilot moves on immediately', async () => {
  const share = vi.fn(async () => {});
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { share, clipboard: { writeText }, canShare: () => true });
  await open('route', 'route-load:stubai');
  const shown = routeShot()!;
  const make = vi.spyOn(shots, 'shotNow').mockResolvedValueOnce(shown);
  const draw = vi.spyOn(pictures, 'pngOf').mockResolvedValueOnce(new Blob(['png'], { type: 'image/png' }));
  await go('show:share');
  const url = linkTo({ sent: Date.now() });
  await tap('[aria-label="Copy link"]');
  expect(writeText).toHaveBeenCalledWith(url);
  find('[aria-label="Send link and forecast"]').click();
  find('[aria-label="Send image"]').click();
  actText('shut');
  actText('later:2');
  await settle();
  expect(linkTo({ sent: Date.now() })).not.toBe(url);
  expect(share).toHaveBeenCalledWith({ title: 'Windmark', text: shown.text, url });
  expect(draw.mock.calls[0]?.[0]).toBe(shown);
  expect(make).toHaveBeenCalledOnce();
});
it('clears a stale forecast on feed refresh and can still send just the link', async () => {
  const share = vi.fn(async () => {});
  vi.stubGlobal('navigator', { share });
  await open('open:elfer', 'show:share');
  expect(has('.shot svg')).toBe(true);
  const send = find('[aria-label="Send link and forecast"]');
  send.focus();
  vi.spyOn(shots, 'shotNow').mockResolvedValueOnce(undefined);
  use(changed({}));
  await settle();
  expect(document.activeElement).toBe(send);
  expect(has('.shot svg')).toBe(false);
  await tap('[aria-label="Send image"]');
  expect(said.at(-1)?.words).toBe('Image not ready yet');
  const url = linkTo({ sent: Date.now() });
  send.click();
  actText('shut');
  actText('later:2');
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
it('replaces a rejected preview with a retry and leaves the link available', async () => {
  await open('route', 'route-load:stubai');
  vi.spyOn(shots, 'shotNow').mockRejectedValueOnce(new Error('chunk failed')).mockResolvedValueOnce(routeShot());
  await go('show:share');
  expect(has('[aria-label="Copy link"]')).toBe(true);
  expect(has('.shot svg')).toBe(false);
  await tap('.shot button');
  expect(has('.shot svg')).toBe(true);
});
it.each([
  ['route', 'route-load:stubai'],
  ['open:elfer', 'glide']
])('distinguishes missing ground from a pending preview after %s and %s', async (first, second) => {
  await open(first, second);
  use(changed({ relief: () => LOADING }));
  await go('show:share');
  expect(has('.shot .loading')).toBe(true);
  const retry = vi.fn(() => use(feed));
  use(changed({ relief: () => blank('failed'), retry }));
  await settle();
  // A first visit also waits for the route or glide picture module.
  await vi.waitFor(() => expect(has('.shot button')).toBe(true));
  expect(has('.shot .loading')).toBe(false);
  expect(has('[aria-label="Copy link"]')).toBe(true);
  await tap('[aria-label="Send image"]');
  expect(said.at(-1)?.words).toBe('Image unavailable');
  await tap('.shot button');
  expect(retry).toHaveBeenCalledOnce();
  expect(has('.shot svg')).toBe(true);
});
it.each(['time', 'feed'])('clears the old picture while the next one loads after a %s change', async change => {
  await open('open:elfer', 'show:share');
  expect(has('.shot svg')).toBe(true);
  let release!: (value: null) => void;
  const delayed = new Promise<null>(resolve => {
    release = resolve;
  });
  vi.spyOn(shots, 'shotNow').mockReturnValueOnce(delayed);
  if (change === 'time') await go('later:1');
  else {
    use(changed({}));
    await settle();
  }
  expect(has('.shot svg')).toBe(false);
  await go('later:1');
  const fresh = find('.shot svg');
  release(null);
  await settle();
  expect(find('.shot svg')).toBe(fresh);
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
it('acknowledges only the request to download an image or route', async () => {
  vi.stubGlobal('navigator', {});
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await open('route', 'route-load:stubai', 'route-file:gpx');
  expect(said.at(-1)?.words).toContain('Download requested');
  await go('show:share');
  vi.spyOn(pictures, 'pngOf').mockResolvedValueOnce(new Blob(['png'], { type: 'image/png' }));
  await tap('[aria-label="Send image"]');
  expect(said.filter(message => message.words.includes('Download requested'))).toHaveLength(2);
});
