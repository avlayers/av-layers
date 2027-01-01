import { expect, it } from 'vitest';
import { DEFAULT_LIMITS, IMPERIAL, kmh, METRIC, UNITS, windVerdict, type Spot, type Verdict } from '@av/pilot';
import { UNKNOWN, verdictOf } from '@av/air';
import { format, limitsNow, S, strainNow, type Assessment } from '@av/state/testing';
import { overLimit, stepOf } from '@av/tokens';
import { LOOSE, STRICT } from '../../../../packages/pilot/test/limits.ts';
import { LAYERS, NOTHING } from './layers.ts';

const PEOPLE = [STRICT, DEFAULT_LIMITS, LOOSE, { ...LOOSE, wind: kmh(36), gust: kmh(44) }];
const SPEEDS = Array.from({ length: 1700 }, (_, i) => 2 + i * 0.013);
/** The verdict that the colour of a speed stands for. */
function shown(what: 'speed' | 'gust', speed: number): Verdict {
  const scale = LAYERS[what].scale(1);
  const colour = scale.colors[stepOf(scale, speed) - 1];
  if (colour === overLimit.no) return 'no';
  return colour === overLimit.care ? 'care' : 'ok';
}

it('has the cloud base above the sea in both modes, on the map and in the legend', () => {
  const { at, unit } = LAYERS.base;
  const facts = { air: { cumulus: 2600 } } as Assessment['facts'];
  const said = [false, true].map(above => {
    S.above = above;
    return [at!({ facts } as Assessment, { alt: 1800 } as Spot), unit()];
  });
  expect(said).toEqual([
    ['2600', 'm MSL'],
    ['2600', 'm MSL']
  ]);
});
it('has no cloud base only where the forecast has no cumulus', () => {
  const said = (['none', 'spread', null] as const).map(clouds =>
    LAYERS.base.at!({ facts: { air: { cumulus: null }, hour: { lift: { clouds } } } } as Assessment, {} as Spot)
  );
  expect(said).toEqual([NOTHING, UNKNOWN, UNKNOWN]);
});
it.each([METRIC, IMPERIAL])('colours wind and gusts like their verdict at launch, %o', units => {
  for (const limits of PEOPLE) {
    Object.assign(S, { units, limits });
    expect(SPEEDS.filter(speed => shown('speed', speed) !== windVerdict(limitsNow(), speed, null))).toEqual([]);
    expect(SPEEDS.filter(speed => shown('gust', speed) !== windVerdict(limitsNow(), 0, speed))).toEqual([]);
  }
});
it.each(UNITS.wind)('begins the colour over a gust limit in the key with the first number above it, in %s', wind => {
  for (let n = 20; n < 40; n++) {
    S.units = { ...METRIC, wind };
    const { gust, step } = format();
    S.limits = { ...LOOSE, gust: n * step };
    const { step: key, scale } = LAYERS.gust;
    expect(shown('gust', n * step)).toBe('ok');
    expect(key(scale(1).steps.at(-2)!)).toBe(gust((n + 1) * step));
  }
});
it('colours the wind at an altitude like the winds of a windgram, and the gusts still like those at launch', () => {
  Object.assign(S, { limits: STRICT });
  S.map.height = { kind: 'sea', metres: 2500 };
  expect(SPEEDS.filter(speed => shown('speed', speed) !== verdictOf(strainNow()(speed)))).toEqual([]);
  expect(SPEEDS.filter(speed => shown('gust', speed) !== windVerdict(limitsNow(), 0, speed))).toEqual([]);
});
