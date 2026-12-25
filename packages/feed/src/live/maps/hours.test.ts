import { describe, expect, it } from 'vitest';
import { CLOUD_CUMULUS } from '@av/contracts/wind-data';
import { call, facts, PILOTS, type Call, type Spot } from '@av/pilot';
import { windAt, type Hour, type Level } from '@av/sky';
import { CLEAR, noon, slope } from '../../../../pilot/test/noon.ts';
import { hourAt, windDown, type Readers } from './hours.ts';

const level = (z: number, u: number, v = 0): Level => ({ z, temp: null, dew: null, u, v, up: null });
describe('the wind on a slope below the lowest served height', () => {
  it('goes on as it changes just above', () => {
    const { wind, rough } = windDown(1430, level(1844, 12.5), level(1994, 13.9), [1.2, 0]);
    expect(wind[0]).toBeCloseTo(8.6, 1);
    expect(rough).toBe(false);
  });
  it('is never calmer than a 10 m wind that blows the same way', () => {
    expect(windDown(1000, level(1100, 4), level(1250, 9), [3, 1])).toEqual({ wind: [3, 1], rough: false });
  });
  it('is a guess over a valley wind that blows another way', () => {
    const { wind, rough } = windDown(1530, level(1669, 0.7, 0.4), level(1819, 1.1, 0.6), [-3.8, -0.6]);
    expect([wind[0] > 0, rough]).toEqual([true, true]);
  });
  it('does not guess further than half a kilometre', () => {
    expect(windDown(0, level(2000, 12), level(2150, 13), [1, 0]).wind[0]).toBe(9);
  });
});

/** What the tiles keep of an hour, read at any place. */
function tilesOf(hour: Hour): Readers {
  const at = (z: number) => {
    const blow = windAt(hour, z);
    const to = ((blow!.from + 180) * Math.PI) / 180;
    return [Math.sin(to) * blow!.speed, Math.cos(to) * blow!.speed] as const;
  };
  return {
    ground: () => hour.ground,
    ten: () => [hour.u!, hour.v!],
    stack: [100, 250, 500, 1000, 1500, 2000, 3000].map(height => [height, () => at(hour.ground + height)]),
    gust: () => hour.gust,
    rain: () => hour.rain,
    storm: () => hour.storm,
    cover: () => hour.cover.all,
    lowCover: () => hour.cover.low,
    climb: () => hour.lift.climb,
    top: () => hour.lift.top,
    base: () => hour.lift.base,
    tier: () => (hour.lift.clouds === 'cumulus' ? CLOUD_CUMULUS : 0)
  };
}
/** A call as a mark shows it: `?` for a dashed edge. */
const markOf = ({ verdict, soft }: Call): string => verdict + (soft ? '?' : '');
describe('a mark on the map', () => {
  const callOf = (hour: Hour, spot: Spot): string => markOf(call(facts(hour, spot), spot, PILOTS.xc, CLEAR));
  const onMap = (hour: Hour, spot: Spot): string => {
    const own = hourAt(tilesOf(hour), hour, spot)!;
    return callOf({ ...own, risks: hour.risks }, spot);
  };
  it('says the same as the page of the launch on a quiet day', () => {
    expect([onMap(noon(), slope()), callOf(noon(), slope())]).toEqual(['ok', 'ok']);
  });
  it('is never sure of a launch that its page calls into cloud', () => {
    const days = [1100, 1500, 1780, 2200].flatMap(alt =>
      [1050, 1400, 1700, 2100].flatMap(lo =>
        [0.3, 0.55, 0.8, 1].flatMap(cover => [null, 1900, 2600].map(base => ({ alt, lo, cover, base })))
      )
    );
    const wrong = days.filter(({ alt, lo, cover, base }) => {
      const hour = noon({
        wet: [[lo, lo + 350]],
        cover: { all: cover, low: cover, mid: 0, high: 0 },
        lift: { top: 2800, climb: 1.5, base, cloudTop: null, clouds: base === null ? 'none' : 'cumulus' }
      });
      const spot = slope({ alt });
      return callOf(hour, spot).startsWith('no') && onMap(hour, spot) === 'ok';
    });
    expect(wrong).toEqual([]);
  });
});
