/** What a pilot saw on the Share page is what the recipient gets. */
import { expect, it, vi } from 'vitest';
import { actText, clockNow, S } from '@av/state';
import { readLink, writeLink } from '@av/state/link';
import { changed, find, go, open, pass, settle, tap, use } from './app.ts';
const COPY = '[aria-label="Copy link"]';

it('dates the displayed forecast when it is copied or sent, even after a long pause', async () => {
  const writeText = vi.fn(async (_url: string) => {});
  const share = vi.fn(async (_data: ShareData) => {});
  vi.stubGlobal('navigator', { share, clipboard: { writeText } });
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 7, 13, 9));
  await open('open:elfer', 'show:share');
  const copied = Date.UTC(2026, 7, 13, 9, 30);
  now.mockReturnValue(copied);
  await tap(COPY);
  const sent = Date.UTC(2026, 7, 13, 9, 45);
  now.mockReturnValue(sent);
  await tap('[aria-label="Send link and forecast"]');
  const link = readLink(new URL(writeText.mock.calls[0]![0]).search);
  expect(link.sent).toBe(copied);
  expect(link.limits).not.toBeNull();
  expect(readLink(new URL(share.mock.calls[0]![0].url!).search)).toEqual({ ...link, sent });
});

it('pauses playback on Share and keeps keyboard focus on the original button', async () => {
  const writeText = vi.fn(async (_url: string) => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  await open('open:elfer');
  await tap('[data-act="play"]');
  expect(S.play).toBe(true);
  await tap('[data-act="show:share"]');
  const link = find(COPY);
  const maps = find<HTMLAnchorElement>('.share-maps a').href;
  const time = S.t;
  link.focus();
  await pass(1400);
  expect([S.play, S.t, find<HTMLAnchorElement>('.share-maps a').href]).toEqual([false, time, maps]);
  expect(document.activeElement).toBe(link);
  const expected = new URLSearchParams(writeLink(S, clockNow())).get('t');
  link.click();
  await settle();
  expect(new URL(writeText.mock.calls[0]![0]).searchParams.get('t')).toBe(expected);
});
it('uses the displayed link when the model advances before the next paint', async () => {
  const writeText = vi.fn(async (_url: string) => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  await open('open:elfer', 'show:share');
  const expected = new URLSearchParams(writeLink(S, clockNow())).get('t');
  const link = find(COPY);
  link.focus();
  actText('later:1');
  link.click();
  await settle();
  expect(new URL(writeText.mock.calls[0]![0]).searchParams.get('t')).toBe(expected);
  expect(document.activeElement).toBe(link);
  use(changed({}));
  await settle();
  expect(document.activeElement).toBe(link);
  await go('shut');
});
