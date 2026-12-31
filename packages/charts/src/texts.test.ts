import { expect, it } from 'vitest';
import { hour } from '../../air/test/make.ts';
import { read } from '@av/air';
import { formatter, IMPERIAL, METRIC } from '@av/pilot';
import { climbRow } from './edges.ts';
import { roughClimb, roughHeight } from './rough.ts';
import { writtenWind } from './texts.ts';

const format = formatter(METRIC);
const kmh = (value: number): number => value / 3.6;
it('writes a wind several days ahead in coarse steps', () => {
  const written = (speed: number, from: number, rough: 'outlook' | null) => {
    const wind = writtenWind(format, { speed: kmh(speed), from }, { rough });
    return [format.wind(wind.speed), wind.from];
  };
  expect(written(7, 350, 'outlook')).toEqual(['5', 0]);
  expect(written(13, 100, 'outlook')).toEqual(['15', 90]);
  expect(written(13, 100, null)).toEqual(['13', 100]);
});
it('writes heights and climb rates several days ahead in coarse steps, above a launch never rounded up', () => {
  const written = [METRIC, IMPERIAL, { ...IMPERIAL, climb: 'm/s' } as const].map(units => {
    const own = formatter(units);
    const heights = (
      [
        [2580, null],
        [2580, 500],
        [650, 500]
      ] as const
    ).map(([z, from]) => roughHeight(own, z, from));
    return [...heights, roughClimb(own, 2.6)];
  });
  expect(written).toEqual([
    ['~2500', '~+2000', '<250', '~3'],
    ['~8000', '~+6000', '<1000', '~500'],
    ['~8000', '~+6000', '<1000', '~3']
  ]);
});
it('writes one climb rate for a frame several days ahead, not one for each of its hours', () => {
  const day = (rough: 'outlook' | null) =>
    [9, 10, 11, 12, 13, 14].map(h => {
      const lift = { ...hour(h).lift, top: 2000, climb: h < 12 ? 1 : 2 };
      return read({ ...hour(h), lift, rough, validAt: h < 12 ? 10 : 13 });
    });
  const chips = (rough: 'outlook' | null) =>
    [...climbRow(format, { airs: day(rough), x: h => h * 40 }).matchAll(/x="([\d.]+)"[^>]*>([^<]+)<\/text>/g)].map(
      ([, x, text]) => [Number(x) / 40, text]
    );
  expect(chips('outlook')).toEqual([
    [10, '~1'],
    [13, '~2']
  ]);
  expect(chips(null)).toHaveLength(6);
});
it('has the climb rate of the current hour, and else those of the hours that have a number below', () => {
  const airs = [9, 10, 11, 12, 13, 14, 15].map(h =>
    read({ ...hour(h), lift: { ...hour(h).lift, top: 2000, climb: h / 10 } })
  );
  const hours = (now?: number) =>
    [
      ...climbRow(format, { airs, x: h => h * 18, ...(now !== undefined && { now }) }).matchAll(
        /x="([\d.]+)"[^>]*>[^<]+<\/text>/g
      )
    ].map(([, x]) => Number(x) / 18);
  expect(hours()).toEqual([10, 12, 14]);
  expect(hours(13)).toEqual([10, 13]);
  expect(hours(12)).toEqual([10, 12, 14]);
});
it('has the climb rates of a day that goes from every hour to every third one', () => {
  const airs = [6, 7, 8, 11, 14, 17].map(h => read({ ...hour(h), lift: { ...hour(h).lift, top: 2000, climb: 1 } }));
  const hours = (now: number, wide: number) =>
    [...climbRow(format, { airs, x: h => h * wide, now }).matchAll(/x="([\d.]+)"[^>]*>[^<]+<\/text>/g)].map(([, x]) =>
      Math.round(Number(x) / wide)
    );
  for (const now of [8, 11, 14, 17]) expect(hours(now, 18), String(now)).toEqual([6, 8, 11, 14, 17]);
  /* room for one in three hours */
  expect(hours(11, 11)).toEqual([6, 11, 14, 17]);
  expect(hours(8, 11)).toEqual([8, 11, 14, 17]);
});
