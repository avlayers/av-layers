/** A link opens the same forecast frame in v1 and v2, for any offset of the time zone. */
import { beforeEach, expect, it } from 'vitest';
import { clockAt, waitingFeed } from '@av/feed';
import { xy } from '@av/pilot';
import { momentIn } from '../../../../packages/feed/src/live/frames.ts';
import { buildOf, firstHours } from '../../../../packages/feed/test/served.ts';
import { committedFrame } from '../../../preview/src/features/timeline/timeline-model';
import { clockNow, fullHour, missedMoment, showMoment, syncClock } from '../../src/core/clock.ts';
import { connect } from '../../src/core/feed.ts';
import { readLink, writeLink } from '../../src/core/link/index.ts';
import { reset, S } from '../../src/core/state.ts';

const NOW = Date.UTC(2026, 9, 12, 4);
const build = buildOf({ model: 'gfs', id: 'b', cycle: Date.UTC(2026, 9, 12), hours: firstHours(72) });
const inV1 = (link: string): number =>
  Date.parse(committedFrame(build, new URLSearchParams(link).get('t'), NOW).validTime!);
const inV2 = (): number => momentIn(build, fullHour(S.t))!.now.at;
beforeEach(() => {
  reset();
});

it.each([
  { zone: 'Europe/Vienna', lat: 47.1, lon: 11.3 },
  { zone: 'Asia/Kolkata', lat: 32.06, lon: 76.74 },
  { zone: 'Asia/Kathmandu', lat: 28.24, lon: 83.95 },
  { zone: 'Australia/Adelaide', lat: -34.9, lon: 138.6 },
  { zone: 'America/St_Johns', lat: 47.56, lon: -52.71 }
])('in $zone', ({ zone, lat, lon }) => {
  [S.map.x, S.map.y] = xy(lat, lon);
  connect({ ...waitingFeed(), clock: () => clockAt(zone, NOW) });
  syncClock();
  for (const hour of [32, 35, 38, 41]) {
    const frame = Math.ceil(clockNow().ms(hour) / 3_600_000) * 3_600_000;
    const link = `?t=${new Date(frame).toISOString()}`;
    showMoment({ ms: readLink(link).at!, place: { lat, lon }, isExact: false });
    expect(missedMoment()).toBeNull();
    expect(new Date(inV2()).toISOString()).toBe(new Date(inV1(link)).toISOString());

    S.t = hour;
    const own = writeLink(S, clockNow());
    expect(new Date(inV1(own)).toISOString()).toBe(new Date(inV2()).toISOString());
  }
});
