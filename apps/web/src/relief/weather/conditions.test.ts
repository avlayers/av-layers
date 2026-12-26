import { expect, it } from 'vitest';
import { waitingFeed } from '@av/feed';
import { read } from '@av/sky';
import { noon, slope } from '../../../../../packages/pilot/test/noon.ts';
import { connect } from '../../core/feed.ts';
import { conditionsOf } from './conditions.ts';

/* the clock is that of a feed */
connect(waitingFeed());
const LIFT = { top: 2900, climb: 2, base: 2600, cloudTop: 2900, clouds: 'cumulus' } as const;
const linesFor = (change: Parameters<typeof noon>[0]) =>
  conditionsOf({ place: slope(), t: 13, air: read(noon(change)), heights: () => [null, null, null], hasLines: true })
    .lines;

it('the slopes have no line for the lift in a storm, and none for its clouds below a closed layer', () => {
  const [lift, base] = linesFor({ lift: LIFT });
  expect([lift, base]).toEqual([1, 0.8]);
  expect(linesFor({ lift: LIFT, storm: 2 })[0]).toBe(0);
  expect(linesFor({ lift: LIFT, wet: [[2800, 4000]], cover: { all: 1, low: 1, mid: 0, high: 0 } })[1]).toBe(0);
});
