// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { outlookShiftKit } from '@av/client';
import { outlookPointBuild } from '~tests/client-point-fixture.ts';
import { fixture, frameOf, merged, point, recorded } from '~tests/windgram-harness.ts';
import { createPointCharts } from './point-charts.ts';
import { preparePointData } from './point-data.ts';

it('shows and says of an outlook day what it was in the previous run', () => {
  const build = outlookPointBuild(), hour = recorded('alice-springs').forecast.hours.find(({ thermalVelocityMps }) => (thermalVelocityMps ?? 0) > 2)!;
  const frames = build.manifest.frames.map(frame => frameOf(hour, frame)), days = ['2026-11-03', '2026-11-04', '2026-11-05'];
  const previous = { build, stars: new Map(), kit: { ...outlookShiftKit, outlookShifts: () => new Map([['2026-11-04', { now: 2, was: 4 } as const]]) } };
  const options = { point, totalFrames: frames.length, previous };
  const { site, isSettled, derive } = preparePointData(build, { frames }, options as never);
  const host = document.createElement('div'), act = vi.fn(), names = () => [...host.querySelectorAll('.day-name')].map(name => name.textContent);
  const charts = createPointCharts({ windgram: host, sounding: document.createElement('div'), status: null }, build, point, site.timeZone, isSettled,
    { onFrame: act, step: act, openDay: act, showDays: act });
  const data = derive({ frames }, options as never);
  charts.update({ data, loading: false, units: 'metric', theme: 'paper', days, selected: null });
  charts.windgram(390, 390);
  expect([...host.querySelectorAll('.wg-day')].map(button => button.getAttribute('aria-label'))).toEqual(['Tuesday 3, outlook', 'Wednesday 4, outlook, was 4 stars at 00Z', 'Thursday 5, outlook']);
  expect(names()).toEqual(['Tue 3', '4→2★', 'Thu 5']);
  charts.windgram(1440, 390);
  expect(names()).toEqual(['Tue 3', 'Wed 4 · 4→2★', 'Thu 5']);
  // Too narrow even for the change: the name alone.
  const hazard = { ...options, previous: { ...previous, kit: { ...outlookShiftKit, outlookShifts: () => new Map([['2026-11-04', { now: 'hazard', was: 1 } as const]]) } } };
  charts.update({ data: derive({ frames }, hazard as never), loading: false, units: 'metric', theme: 'paper', days, selected: null });
  charts.windgram(320, 390);
  expect(names()).toEqual(['Tue 3', 'Wed 4', 'Thu 5']);
  charts.dispose();
});

describe('the charts of a launch', () => {
  const { build, sample, profile } = fixture([14, 15, 16]), frames = merged({ sample, profile }), options = { point, totalFrames: 3 };
  const { site, isSettled, derive } = preparePointData(build, { frames }, options as never);
  const hosts = () => ({ windgram: document.createElement('div'), sounding: document.createElement('div'), status: document.createElement('p') });
  const act = vi.fn(), actions = { onFrame: act, step: act, openDay: act, showDays: act };
  const input = (selected: string, over = {}) => ({ data: derive({ frames }, options as never), loading: false, units: 'metric' as const, theme: 'paper' as const, days: ['2026-10-30'], selected, ...over });

  it('speaks the hour of the chart in view', () => {
    const at = hosts(), charts = createPointCharts(at, build, point, site.timeZone, isSettled, actions);
    charts.update(input(frames[0]!.validTime));
    charts.windgram(390, 390);
    const first = at.status.textContent;
    expect(first).toMatch(/ 10:00, /);
    at.windgram.inert = true;
    charts.update(input(frames[2]!.validTime));
    charts.sounding(390, 300);
    expect(at.status.textContent).toMatch(/ 12:00, /);
    charts.dispose();
  });

  it('asks again for ground that did not load, and once for ground that did', async () => {
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now), at = hosts(), charts = createPointCharts(at, build, point, site.timeZone, isSettled, actions);
    const groundAlong = vi.fn((points: readonly unknown[]) => groundAlong.mock.calls.length < 2 ? Promise.reject(new Error('offline')) : Promise.resolve(new Float32Array(points.length).fill(900)));
    const drawAt = async (ms: number) => {
      now = ms;
      charts.update(input(frames[0]!.validTime, { launch: { name: 'Ridge', altitude: 1600, wind: 0b10 }, groundAlong }));
      charts.windgram(390, 390);
      await new Promise(done => setTimeout(done));
      return groundAlong.mock.calls.length;
    };
    expect([await drawAt(0), await drawAt(1_000), await drawAt(31_000), await drawAt(90_000)]).toEqual([1, 1, 2, 2]);
    charts.dispose();
    clock.mockRestore();
  });
});
