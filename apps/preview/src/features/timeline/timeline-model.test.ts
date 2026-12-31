import { describe, expect, it } from 'vitest';
import { selectHostFrame, type PinnedBuild } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import { fixtureBuild } from '~tests/forecast-fixture';
import { committedFrame, frameIndexFor } from './timeline-model';

const frames = [
  { validTime: '2026-01-01T09:00:00.000Z' },
  { validTime: '2026-01-01T12:00:00.000Z' },
  { validTime: '2026-01-01T15:00:00.000Z' }
];

describe('frameIndexFor', () => {
  it('prefers an exact requested time', () => {
    expect(frameIndexFor(frames, frames[1]!.validTime, Date.parse('2026-01-01T00:00:00Z'))).toBe(1);
  });

  it('chooses the nearest requested time', () => {
    expect(frameIndexFor(frames, '2026-01-01T13:00:00.000Z', 0)).toBe(1);
    expect(frameIndexFor(frames, '2026-01-01T14:00:00.000Z', 0)).toBe(2);
  });

  it.each([-1, 0, 4.5, 24])('opens %s h into a run on the frame an offline pack stores for that hour', hours => {
    const frames = renderedFrames(fixtureBuild().manifest), now = Date.parse(frames[0]!.validTime) + hours * 3_600_000;
    expect(frames[frameIndexFor(frames, null, now)]).toBe(selectHostFrame(frames, now));
  });

  it('falls back to the latest frame at or before now', () => {
    expect(frameIndexFor(frames, null, Date.parse('2026-01-01T13:30:00Z'))).toBe(1);
    expect(frameIndexFor(frames, null, Date.parse('2026-01-02T00:00:00Z'))).toBe(2);
  });
});

describe('committedFrame', () => {
  it('selects the nearest frame and commits its valid time', () => {
    const build = fixtureBuild();
    const frames = renderedFrames(build.manifest);
    const committed = committedFrame(build, frames[1]!.validTime, Date.now());
    expect(committed.id).toBe(frames[1]!.id);
    expect(committed.validTime).toBe(frames[1]!.validTime);
  });

  it('opens an offline pack past its hourly map on the last frame it holds (#1546)', () => {
    const base = fixtureBuild(), cycle = '2026-12-10T12:00:00Z', hour = (lead: number) => new Date(Date.parse(cycle) + lead * 3_600_000).toISOString();
    const frames = [71, 72, 75, 78].map(lead => ({ ...base.manifest.frames[0]!, id: `f${lead}`, validTime: hour(lead) }));
    const build = (fromDevice: boolean) => ({ ...base, ...fromDevice ? { fromDevice } : {}, manifest: { ...base.manifest, model: 'gfs', cycle, frames, mapFrameCount: 4 } }) as PinnedBuild;
    expect(committedFrame(build(false), hour(78), Date.parse(cycle)).id).toBe('f78');
    expect(committedFrame(build(true), hour(78), Date.parse(cycle)).id).toBe('f72');
  });

  it('keeps the committed time when a replacement model has a different grid', () => {
    const first = fixtureBuild();
    const committed = committedFrame(first, '2026-10-30T04:40:00.000Z', Date.now());
    expect(committed.validTime).toBe('2026-10-30T06:00:00.000Z');
    const base = first.manifest.frames[0]!;
    const frames = ['04', '05', '06'].map((hour, index) => {
      const validTime = `2026-10-30T${hour}:00:00.000Z`, end = Date.parse(validTime);
      return { ...base, id: `b${index}`, intervalStart: new Date(end - 3_600_000).toISOString(), intervalEnd: validTime, validTime };
    });
    const second = fixtureBuild({ buildId: `20260101T000000Z-${'b'.repeat(36)}`, frames });
    const again = committedFrame(second, committed.validTime, Date.now());
    expect(again.validTime).toBe('2026-10-30T06:00:00.000Z');
  });

  it('falls back to the latest frame at or before now when no time is requested', () => {
    const build = fixtureBuild();
    const frames = renderedFrames(build.manifest);
    const committed = committedFrame(build, null, Date.parse(frames[0]!.validTime) + 1);
    expect(committed.id).toBe(frames[0]!.id);
  });
});
