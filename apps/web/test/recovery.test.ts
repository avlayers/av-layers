/** Late or rejected work must not leave a misleading picture, position or confirmation. */
import { expect, it, vi } from 'vitest';
import { blank, LOADING } from '@av/feed';
import { xy } from '@av/pilot';
import { momentText, msOf, S } from '@av/state';
import { reportLink } from '../src/pages/settings/report.ts';
import * as shots from '../src/share/shot/index.ts';
import { routeShot } from '../src/share/shot/route.ts';
import { sendPicture } from '../src/share/send.ts';
import { changed, feed, find, go, has, open, press, said, settle, tap, use } from './app.ts';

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
it('replaces a rejected preview with a retry and leaves the link available', async () => {
  await open('route', 'route-load:stubai');
  vi.spyOn(shots, 'shotNow').mockRejectedValueOnce(new Error('chunk failed')).mockResolvedValueOnce(routeShot());
  await go('show:share');
  expect(has('[data-act="send-link"]')).toBe(true);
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
  expect(has('.shot .loading')).toBe(false);
  expect(has('[data-act="send-link"]')).toBe(true);
  await go('send-picture');
  expect(said.at(-1)?.words).toBe('Image unavailable');
  await tap('.shot button');
  expect(retry).toHaveBeenCalledOnce();
  expect(has('.shot svg')).toBe(true);
});
it('clears the old picture while the next one loads', async () => {
  await open('open:elfer', 'show:share');
  expect(has('.shot svg')).toBe(true);
  let release!: (value: null) => void;
  const delayed = new Promise<null>(resolve => {
    release = resolve;
  });
  vi.spyOn(shots, 'shotNow').mockReturnValueOnce(delayed);
  await go('later:1');
  expect(has('.shot svg')).toBe(false);
  await go('later:1');
  const fresh = find('.shot svg');
  release(null);
  await settle();
  expect(find('.shot svg')).toBe(fresh);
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
  await sendPicture(new Blob(['png'], { type: 'image/png' }));
  expect(S.message?.words).toContain('Download requested');
});
