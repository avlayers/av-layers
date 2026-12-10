import { describe, expect, it } from 'vitest';
import { dateChunks, ridgeHours } from './ridge-validate';

describe('ridge hindcast input', () => {
  it('cuts a season into quarters, inclusive of both ends', () => {
    expect(dateChunks('2025-12-01', '2026-11-30')).toEqual([['2025-12-01', '2026-03-02'], ['2026-03-03', '2026-06-02'], ['2026-06-03', '2026-09-02'], ['2026-09-03', '2026-11-30']]);
    expect(dateChunks('2026-06-01', '2026-06-01')).toEqual([['2026-06-01', '2026-06-01']]);
  });

  it('builds the rule hour from an Open-Meteo response: levels above the model ground, ascending', () => {
    const hourly = {
      time: ['2026-06-01T20:00', '2026-06-01T21:00'], temperature_2m: [18, 18], dew_point_2m: [14, 14], wind_speed_10m: [5, null], wind_direction_10m: [270, 270],
      wind_gusts_10m: [8, 8], cloud_cover_low: [70, 0], precipitation: [0, 0], weather_code: [95, 0], is_day: [1, 1],
      wind_speed_80m: [6, 6], wind_direction_80m: [180, 180], temperature_80m: [17.5, 17.5],
      geopotential_height_1000hPa: [40, 40], temperature_1000hPa: [18, 18], dew_point_1000hPa: [14, 14], wind_speed_1000hPa: [5, 5], wind_direction_1000hPa: [270, 270],
      geopotential_height_925hPa: [760, 760], temperature_925hPa: [14, 14], dew_point_925hPa: [13.5, 13.5], wind_speed_925hPa: [8, 8], wind_direction_925hPa: [90, 90]
    };
    const [first, second] = ridgeHours({ elevation: 50, hourly });
    expect(second!.hour).toBeNull();
    const hour = first!.hour!;
    expect(hour).toMatchObject({ modelTerrainM: 50, wind10m: { mps: 5, fromDeg: 270 }, wet: true, night: false, lowCloudPct: 70, stars: null });
    expect(hour.gustKmh).toBeCloseTo(28.8, 5);
    expect(hour.cloudBaseM).toBe(52 + 500);
    expect(hour.levels.map(l => l.heightM)).toEqual([52, 130, 760]);
    expect(hour.levels[1]!.uMps).toBeCloseTo(0, 5);
    expect(hour.levels[1]!.vMps).toBeCloseTo(6, 5);
    expect(hour.levels[2]).toMatchObject({ pressureHpa: 925, temperatureC: 14, dewPointC: 13.5 });
    expect(hour.levels[2]!.uMps).toBeCloseTo(-8, 5);
  });
});
