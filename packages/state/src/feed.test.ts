import { expect, it, vi } from 'vitest';
import { waitingFeed } from '@av/feed';
import { S } from './state.ts';
import { connect, drawScreen } from './feed.ts';

vi.mock('./frames.ts', () => ({ render: () => {} }));
const source = () => ({ ...waitingFeed(), beginDraw: vi.fn(), endDraw: vi.fn() });
it('keeps page demand until the shared map frame and closes the originating feed only once', () => {
  const a = source();
  const b = source();
  connect(a);
  const frames: (() => void)[] = [];
  const queue = (finish: () => void) => frames.push(finish);
  drawScreen(queue);
  drawScreen(queue);
  expect(a.beginDraw).toHaveBeenCalledOnce();
  expect(a.endDraw).not.toHaveBeenCalled();
  expect(frames[0]).toBe(frames[1]);
  connect(b);
  drawScreen(queue);
  frames[0]!();
  expect(a.endDraw).toHaveBeenCalledOnce();
  expect(b.endDraw).not.toHaveBeenCalled();
  frames[2]!();
  expect(b.endDraw).toHaveBeenCalledOnce();
});
it('finishes on page failure and can draw again', () => {
  const feed = source();
  connect(feed);
  expect(() =>
    drawScreen(() => {
      throw new Error('page');
    })
  ).toThrow('page');
  drawScreen(finish => finish());
  expect(feed.beginDraw).toHaveBeenCalledTimes(2);
  expect(feed.endDraw).toHaveBeenCalledTimes(2);
});

it('passes the scrub hour only for active map scrubs', () => {
  const feed = source();
  connect(feed);
  S.scrub = true;
  drawScreen(finish => finish());
  S.scrub = false;
  drawScreen(finish => finish());
  expect(feed.beginDraw.mock.calls).toEqual([[S.t], [undefined]]);
});
