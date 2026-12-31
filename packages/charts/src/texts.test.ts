import { expect, it } from 'vitest';
import { hour } from '../../air/test/make.ts';
import { read } from '@av/air';
import { formatter, METRIC } from '@av/pilot';
import { climbRow } from './edges.ts';
import { writtenWind } from './texts.ts';

const format = formatter(METRIC);
const kmh = (value: number): number => value / 3.6;
it('writes a wind several days ahead in coarse steps, with gusts that are never lower', () => {
  const written = (speed: number, from: number, gust: number | null, rough: 'outlook' | null) => {
    const { wind, gust: gusts } = writtenWind(format, { speed: kmh(speed), from }, gust === null ? null : kmh(gust), {
      rough
    });
    return [format.wind(wind.speed), wind.from, gusts === null ? null : format.gust(gusts)];
  };
  expect(written(7, 350, 6, 'outlook')).toEqual(['5', 0, '10']);
  expect(written(13, 100, 13, 'outlook')).toEqual(['15', 90, '15']);
  expect(written(13, 100, null, 'outlook')).toEqual(['15', 90, null]);
  expect(written(13, 100, 21, null)).toEqual(['13', 100, '21']);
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
