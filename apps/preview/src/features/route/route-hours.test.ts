import { describe, expect, it } from 'vitest';
import { hourConditions, hourSamples, startHours } from './route-hours';

const HOUR = 3_600_000;
// Two days of hourly frames from midnight UTC; the map's clock is UTC.
const frames = Array.from({ length: 48 }, (_, h) => ({ id: `f${h}`, validMs: h * HOUR }));

describe('route start hours', () => {
  it('lists the days and the selected day\'s hours with the sun up', () => {
    const daylight = (ms: number) => ms % (24 * HOUR) >= 8 * HOUR && ms % (24 * HOUR) < 17 * HOUR;
    const { day, days, hours } = startHours(frames, 'f13', 'UTC', daylight);
    expect(day).toBe('1970-01-01');
    expect(days).toEqual([{ key: '1970-01-01', weekday: 4, frame: 'f13' }, { key: '1970-01-02', weekday: 5, frame: 'f37' }]);
    expect(hours.map(item => item.hour)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(startHours(frames, 'missing', 'UTC', daylight).hours).toEqual([]);
  });

  it('keeps the minutes of a zone off the hour', () => {
    expect(startHours(frames, 'f9', 'Asia/Kolkata', () => true).hours.find(item => item.frame === 'f9')).toEqual({ frame: 'f9', hour: 14, minute: 30 });
  });

  it('reads each start\'s points at their ETA', () => {
    // 36 km at 10 m/s: one hour from start to goal.
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.3238 }];
    const { samples, byStart } = hourSamples(points, ['f10', 'f11'], frames, 10);
    expect(byStart[0]).toHaveLength(3);
    expect(samples.map(sample => sample.frame)).toEqual(['f10', 'f11', 'f11', 'f11', 'f12', 'f12']);
    expect(byStart[1]).toEqual([3, 4, 5]);
    expect(hourSamples(points, ['f10', 'f10'], frames, 10).samples).toHaveLength(3);
    const value = { covered: true, noLift: false, liftMslM: 2000, liftAglM: 1500, climbMps: 2, cloudBaseM: null, overdeveloped: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: null, windMps: null, hazard: null, surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null };
    const values = samples.map((_, i) => i === 5 ? { ...value, hazard: 'storm' as const } : value);
    expect(hourConditions(byStart, values, () => 0, samples)).toEqual([{ condition: 'good', hazard: false }, { condition: 'hazard', hazard: true }]);
    // Past the forecast is no data: the start reads from the points it has.
    expect(hourConditions([[0, -1]], values, () => 0, samples)).toEqual([{ condition: 'good', hazard: false }]);
  });
});
