import { describe, expect, it } from 'vitest';
import { solarPosition } from '@av/solar';
import { selectSolarDateFrames, selectSolarDayFrames, type XcFrameMeta } from './solar-day.js';
import { cellSunsetMs } from './flight.js';

function hourlyFrames(startIso: string, count: number): XcFrameMeta[] {
  const startMs = Date.parse(startIso);
  return Array.from({ length: count }, (_, i) => {
    const validMs = startMs + i * 3_600_000;
    return { id: `h${String(i).padStart(3, '0')}`, validTime: new Date(validMs).toISOString(), validMs };
  });
}

describe('selectSolarDateFrames', () => {
  it('selects afternoon frames on 12Z Day-0 eastern-longitude runs even when solar noon precedes frames[0]', () => {
    const frames = hourlyFrames('2026-07-15T12:00:00.000Z', 48);

    // Alps (10°E): solar day 2026-07-15 runs [02:20Z, next-day 02:20Z); solar noon is 11:20Z < 12:00Z.
    const alps = selectSolarDateFrames(frames, 10, '2026-07-15');
    expect(alps.outOfHorizon).toBe(false);
    expect(alps.date).toBe('2026-07-15');
    expect(alps.frames[0]?.validTime).toBe('2026-07-15T12:00:00.000Z');
    expect(alps.frames.at(-1)?.validTime).toBe('2026-07-16T02:00:00.000Z');

    // New Zealand (169.2°E): solar day 2026-07-15 ends at 2026-07-15T15:43:12Z; frames 12Z..15Z still belong to it.
    const nz = selectSolarDateFrames(frames, 169.2, '2026-07-15');
    expect(nz.outOfHorizon).toBe(false);
    expect(nz.date).toBe('2026-07-15');
    expect(nz.frames.map(f => f.validTime)).toEqual([
      '2026-07-15T12:00:00.000Z',
      '2026-07-15T13:00:00.000Z',
      '2026-07-15T14:00:00.000Z',
      '2026-07-15T15:00:00.000Z'
    ]);

    // Contrast: selectSolarDayFrames at synthetic noon (11:20Z) rejects Alps Day-0 because 11:20Z < 12:00Z - 30m.
    const noonRefMs = Date.parse('2026-07-15T00:00:00.000Z') + Math.round((12 - 10 / 15) * 3_600_000);
    expect(selectSolarDayFrames(frames, 10, noonRefMs).outOfHorizon).toBe(true);
  });

  it('rejects truly out-of-horizon bare dates and rolled-over calendar dates', () => {
    const frames = hourlyFrames('2026-07-15T12:00:00.000Z', 48);
    expect(selectSolarDateFrames(frames, 10, '2026-07-14')).toEqual({ date: '2026-07-14', frames: [], outOfHorizon: true });
    expect(selectSolarDateFrames(frames, 10, '2026-07-18')).toEqual({ date: '2026-07-18', frames: [], outOfHorizon: true });
    expect(selectSolarDateFrames(frames, 10, '2026-02-31')).toEqual({ date: '2026-02-31', frames: [], outOfHorizon: true });
    expect(selectSolarDateFrames(frames, NaN, '2026-07-15')).toEqual({ date: '2026-07-15', frames: [], outOfHorizon: true });
    expect(selectSolarDateFrames(frames, Infinity, '2026-07-15')).toEqual({ date: '2026-07-15', frames: [], outOfHorizon: true });
    expect(selectSolarDateFrames([], 10, '2026-07-15')).toEqual({ date: '2026-07-15', frames: [], outOfHorizon: true });
  });
});

describe('cellSunsetMs', () => {
  const frames = hourlyFrames('2026-07-15T17:00:00.000Z', 4);
  const at = (lon: number) => ({ frames, lats: Float64Array.of(46, 46), lons: Float64Array.of(lon, lon + 2) });

  it('finds sunset at the cell to the minute, earlier to the east', () => {
    const sunset = cellSunsetMs(at(6.2), 2, 0);
    expect(sunset).toBeGreaterThan(frames[2]!.validMs);
    expect(solarPosition(46, 6.2, sunset).isDaylight).toBe(true);
    expect(solarPosition(46, 6.2, sunset + 60_000).isDaylight).toBe(false);
    expect(cellSunsetMs(at(6.2), 2, 1)).toBeLessThan(sunset - 7 * 60_000);
  });

  it('ends at the next frame while the sun is up, and at the last frame where the forecast ends (#2323)', () => {
    expect(cellSunsetMs(at(6.2), 0, 0)).toBe(frames[1]!.validMs);
    expect(cellSunsetMs({ ...at(-60), frames: frames.slice(0, 1) }, 0, 0)).toBe(frames[0]!.validMs);
  });
});
