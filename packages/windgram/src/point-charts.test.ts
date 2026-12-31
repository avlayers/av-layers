// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { outlookShiftKit } from '@av/client';
import { outlookPointBuild } from '~tests/client-point-fixture.ts';
import { frameOf, point, recorded } from '~tests/windgram-harness.ts';
import { createPointCharts } from './point-charts.ts';
import { preparePointData } from './point-data.ts';

it('says of an outlook day what it was in the previous run', () => {
  const build = outlookPointBuild(), hour = recorded('alice-springs').forecast.hours.find(({ thermalVelocityMps }) => (thermalVelocityMps ?? 0) > 2)!;
  const frames = build.manifest.frames.map(frame => frameOf(hour, frame)), days = ['2026-11-03', '2026-11-04', '2026-11-05'];
  const previous = { build, stars: new Map(), kit: { ...outlookShiftKit, outlookShifts: () => new Map([['2026-11-04', { now: 2, was: 4 } as const]]) } };
  const options = { point, totalFrames: frames.length, previous };
  const { site, isSettled, derive } = preparePointData(build, { frames }, options as never);
  const host = document.createElement('div'), act = vi.fn();
  const charts = createPointCharts({ windgram: host, sounding: document.createElement('div'), status: null }, build, point, site.timeZone, isSettled,
    { onFrame: act, step: act, openDay: act, showDays: act });
  const data = derive({ frames }, options as never);
  charts.update({ data, loading: false, units: 'metric', theme: 'paper', days, selected: null });
  charts.windgram(390, 390);
  expect([...host.querySelectorAll('.wg-day')].map(button => button.getAttribute('aria-label'))).toEqual(['Tuesday 3, outlook', 'Wednesday 4, outlook, was 4 stars at 00Z', 'Thursday 5, outlook']);
  charts.dispose();
});
