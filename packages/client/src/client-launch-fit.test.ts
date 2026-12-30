import { expect, it } from 'vitest';
import { LAUNCH_FILE_WIND_AGL_M } from '@av/contracts/launch-file';
import { ALOFT_M, assessLaunchFit, launchFit } from './client-launch-fit.js';

/** Good from the south-west, possible either side. */
const wind = 2 << 10 | 1 << 8 | 1 << 12, at = (kmh: number, fromDeg: number) => ({ mps: kmh / 3.6, fromDeg }), calm = at(5, 225);

it.each([
  ['on', { wind }, at(15, 225), calm, 10],
  ['cross', { wind }, at(15, 270), calm, 10],
  ['gusty', { wind }, at(15, 225), calm, 32],
  ['estimated', { wind, windEstimated: true as const }, at(15, 225), calm, 10],
  ['estimated', { wind, windEstimated: true as const }, at(15, 45), calm, 10],
  ['strong-wind', { wind }, at(28, 225), calm, 10],
  ['gusts', { wind }, at(15, 225), calm, 40],
  ['wind-aloft', { wind }, at(15, 225), at(36, 225), 10],
  ['lee', { wind }, at(15, 225), at(25, 45), 10],
  ['tailwind', { wind }, at(15, 45), calm, 10],
  ['light-tailwind', { wind }, at(8, 45), calm, 10],
  ['calm', { wind }, at(5, 45), calm, 10],
  ['any-direction', { wind: 0xaaaa }, at(15, 45), calm, 10],
  ['unread', { wind }, at(15, 225), null, 10],
  ['unread', { wind }, at(15, 225), calm, null],
  ['unread', { wind }, null, calm, 10],
  ['direction-unknown', {}, at(15, 225), calm, 10],
  ['direction-unknown', { wind, name: 'HG-only' }, at(15, 225), calm, 10],
  ['direction-unknown', { wind, name: 'Ridge (no PG)' }, at(15, 225), calm, 10]
])('says %s', (reason, site, ground, aloft, gust) => {
  expect(assessLaunchFit(site, ground, aloft, gust).reason).toBe(reason);
  expect(launchFit(site, ground, aloft, gust)).toBe(assessLaunchFit(site, ground, aloft, gust).fit);
});

it('uses the launch file published model-relative aloft wind height', () => {
  expect(ALOFT_M).toBe(LAUNCH_FILE_WIND_AGL_M);
});
