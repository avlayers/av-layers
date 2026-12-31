/** Day peak of one chosen date, whichever clock chose it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { xcDayOf } from '@av/client/xc-sample';
import { encodeXcBearing, encodeXcKm } from '@av/contracts/xc-file';
import { xy } from '@av/pilot';
import { buildOf, firstHours, HOUR } from '../../../test/served.ts';
import {
  boxAround,
  createXcTestHarness,
  DEFAULT_XC_OPTS as DEFAULT_OPTS,
  makeXcTestTile as makeTile
} from '../../../test/xc.ts';
import { valueOf } from '../../reading.ts';

const fetchXcTile = vi.fn();
const harness = (opts: Parameters<typeof createXcTestHarness>[1]) => createXcTestHarness(fetchXcTile, opts);

beforeEach(() => {
  vi.useFakeTimers();
  fetchXcTile.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('Day peak of a chosen date', () => {
  it('reads one chosen date in Los Angeles from any clock', async () => {
    const start = Date.UTC(2026, 6, 14);
    const build = buildOf({ model: 'gfs', id: 'gfs-1', cycle: start, hours: firstHours(72) });
    const h = harness({ builds: [build] });
    /* 21:00 UTC on 14 and 15 July */
    fetchXcTile.mockResolvedValue(
      makeTile(build, {
        activeFrames: [20, 44],
        fill: ({ openCodes, dirCodes, cells }) => {
          openCodes[1]!.fill(encodeXcKm(30), 0, cells).fill(encodeXcKm(90), cells);
          dirCodes[1]!.fill(encodeXcBearing(90), 0, cells).fill(encodeXcBearing(225), cells);
        }
      })
    );
    const world = boxAround(0, 0, 180);
    const opts = { ...DEFAULT_OPTS, window: 'day' } as const;
    await h.settle(opts, start + 36 * HOUR, world);
    const at = xy(37, -118);
    for (const zone of ['America/Los_Angeles', 'Europe/Paris', 'Asia/Tokyo']) {
      const day = xcDayOf('2026-07-15', zone);
      const field = valueOf(h.tiles(opts, day.noonMs, world, { model: null }, day))!;
      expect([field.at(...at), field.bearingAt?.(...at), field.peakAt?.(...at)]).toEqual([
        90_000,
        225,
        start + 45 * HOUR
      ]);
    }
  });

  it('picks the run that has the chosen date in view from any clock', async () => {
    const cycle = Date.UTC(2026, 6, 14, 12);
    /* RRFS ends at 12:00 UTC on 16 July, before the afternoon in Kansas. */
    const builds = [
      buildOf({ model: 'rrfs', id: 'rrfs-1', cycle, hours: firstHours(48) }),
      buildOf({ model: 'gfs', id: 'gfs-1', cycle, hours: firstHours(120) })
    ];
    const h = harness({ builds, zone: 'America/Chicago' });
    fetchXcTile.mockImplementation(async (_: unknown, build: (typeof builds)[number]) =>
      makeTile(build, { activeFrames: build.manifest.frames.map((_frame, i) => i) })
    );
    const box = boxAround(39, -98, 50);
    const opts = { ...DEFAULT_OPTS, window: 'day' } as const;
    for (const zone of ['America/Chicago', 'Asia/Tokyo'])
      for (const [date, model] of [
        ['2026-07-15', 'rrfs'],
        ['2026-07-16', 'gfs']
      ] as const) {
        const day = xcDayOf(date, zone);
        const field = valueOf(await h.settle(opts, day.noonMs, box, day))!;
        expect([field.from.model, field.at(...xy(39, -98))]).toEqual([model, 60_000]);
      }
  });

  it.each([
    /* The run starts after noon in Japan, the middle of a wide view. */
    ['starts', 'Asia/Tokyo', [6, 48, 48], boxAround(0, 170, 250), -118],
    /* The run ends at 18:00 UTC, after noon in the Alps and before 13:00 in Los Angeles. */
    ['ends', 'Europe/Paris', [0, 18, 18], boxAround(47, 10, 50), 10],
    /* The maps end there, and the hours of places go on. */
    ['leaves the maps', 'Europe/Paris', [0, 48, 18], boxAround(47, 10, 50), 10]
  ] as const)('keeps a day in which the only run %s', async (_, zone, [hour, hours, shown], box, lon) => {
    const cycle = Date.UTC(2026, 6, 16, hour);
    const build = buildOf({ model: 'gfs', id: 'gfs-1', cycle, hours: firstHours(hours), shown });
    const h = harness({ builds: [build], zone });
    fetchXcTile.mockResolvedValue(makeTile(build, { activeFrames: build.manifest.frames.map((_frame, i) => i) }));
    const day = xcDayOf('2026-07-16', 'America/Los_Angeles');
    const opts = { ...DEFAULT_OPTS, window: 'day' } as const;
    const field = valueOf(await h.settle(opts, day.noonMs + HOUR, box, day));
    expect(field?.at(...xy(39, lon))).toBe(60_000);
  });
});
