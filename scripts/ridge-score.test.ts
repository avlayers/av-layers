import { describe, expect, it } from 'vitest';
import { hourLabel, localHour, modelHours, parseCoops, parseIem, wilson, type StationHour } from './ridge-score';

const obs = (kmh: number, fromDeg: number | null, extra: Partial<StationHour> = {}): StationHour => ({ kmh, gustKmh: null, fromDeg, wet: false, storm: false, visKm: 10, ceilingM: null, ...extra });

describe('hourLabel', () => {
  it.each([
    ['in range on the face', obs(16, 280), 'good', null],
    ['35° off is on', obs(16, 305), 'good', null],
    ['36° off is unlabelled', obs(16, 306), null, null],
    ['too light', obs(8, 270), 'light', null],
    ['between light and good', obs(10, 270), null, null],
    ['too strong', obs(25, 270), 'strong', null],
    ['gusty', obs(16, 270, { gustKmh: 40 }), 'strong', null],
    ['blown out', obs(32, 270), 'strong', 'strength'],
    ['blown out by gusts', obs(20, 270, { gustKmh: 45 }), 'strong', 'strength'],
    ['offshore', obs(12, 90), 'off', 'off'],
    ['light and off is unlabelled', obs(6, 90), null, null],
    ['thunder', obs(16, 270, { storm: true, wet: true }), null, 'storm'],
    ['7 kt is good', obs(7 * 1.852, 270), 'good', null],
    ['4 kt is light', obs(4 * 1.852, 270), 'light', null],
    ['14 kt is strong', obs(14 * 1.852, 270), 'strong', null],
    ['rain', obs(16, 270, { wet: true }), null, null],
    ['fog', obs(16, 270, { visKm: 2 }), null, null],
    ['ceiling under crest + 100 m', obs(16, 270, { ceilingM: 190 }), null, null],
    ['ceiling at crest + 100 m', obs(16, 270, { ceilingM: 200 }), 'good', null],
    ['variable direction', obs(16, null), null, null]
  ] as const)('%s', (_, o, label, blown) => {
    expect(hourLabel(o, [270], 100)).toEqual({ label, blown });
  });

  it('reads the nearest of two faces', () => {
    expect(hourLabel(obs(16, 95), [90, 270], 100).label).toBe('good');
  });
});

describe('station parsers', () => {
  const iem = [
    'station,valid,tmpf,dwpf,relh,drct,sknt,p01i,alti,mslp,vsby,gust,skyc1,skyc2,skyc3,skyc4,skyl1,skyl2,skyl3,skyl4,wxcodes',
    'EGJB,2025-06-01 11:50,60,50,70,270,9,M,M,M,6.21,M,FEW,BKN,M,M,1500,3000,M,M,M',
    'EGJB,2025-06-01 12:20,60,50,70,250,12,M,M,M,6.21,20,FEW,M,M,M,1500,M,M,M,-RA',
    'EGJB,2025-06-01 12:50,60,50,70,M,3,M,M,M,0.5,M,OVC,M,M,M,200,M,M,M,FG VCSH',
    'EGJB,2025-06-01 14:30,60,50,70,90,10,M,M,M,6,M,M,M,M,M,M,M,M,M,M'
  ].join('\n');

  it('takes the observation nearest each hour within 20 min, in km/h, with MSL ceilings and weather', () => {
    const hours = parseIem(iem, 100);
    expect([...hours.keys()].map(t => new Date(t).toISOString().slice(11, 16))).toEqual(['12:00', '13:00']);
    const noon = hours.get(Date.parse('2025-06-01T12:00:00Z'))!;
    expect(noon).toMatchObject({ fromDeg: 270, gustKmh: null, wet: false, storm: false });
    expect(noon.kmh).toBeCloseTo(9 * 1.852, 5);
    expect(noon.ceilingM).toBeCloseTo(100 + 3000 * 0.3048, 5);
    const one = hours.get(Date.parse('2025-06-01T13:00:00Z'))!;
    expect(one).toMatchObject({ fromDeg: null, wet: false });
    expect(one.visKm).toBeCloseTo(0.8, 1);
    expect(one.ceilingM).toBeCloseTo(100 + 61, 0);
  });

  it('reads CO-OPS hourly wind in m/s with the METAR weather of the same hour', () => {
    const wx = new Map([[Date.parse('2025-06-01T12:00:00Z'), obs(0, null, { wet: true, ceilingM: 300 })]]);
    const coops = 'Date Time, Speed, Direction, Direction, Gust, X, R\n2025-06-01 12:00,5.0,270,W,7.0,0,0\n2025-06-01 13:00,0,0,N,1,0,0';
    const hours = parseCoops(coops, wx);
    expect(hours.get(Date.parse('2025-06-01T12:00:00Z'))).toMatchObject({ kmh: 18, gustKmh: 25.2, fromDeg: 270, wet: true, ceilingM: 300 });
    expect(hours.get(Date.parse('2025-06-01T13:00:00Z'))).toMatchObject({ kmh: 0, fromDeg: null, wet: false });
    expect(() => parseCoops('{"error":{"message":"No data was found"}}', wx)).toThrow('not a wind table');
  });
});

describe('modelHours', () => {
  const hourly = {
    time: ['2025-06-01T12:00', '2025-06-01T13:00'], temperature_2m: [18, 18], dew_point_2m: [17.5, 10], wind_speed_10m: [5, null], wind_direction_10m: [270, 270],
    wind_gusts_10m: [10, 8], cloud_cover_low: [70, 0], precipitation: [1, 0], weather_code: [3, 0], is_day: [1, 1], boundary_layer_height: [400, 400],
    wind_speed_80m: [6, 6], wind_direction_80m: [270, 270],
    geopotential_height_1000hPa: [40, 40], wind_speed_1000hPa: [9, 9], wind_direction_1000hPa: [270, 270],
    geopotential_height_925hPa: [1100, 1100], wind_speed_925hPa: [10, 10], wind_direction_925hPa: [180, 180]
  };

  it('puts every source on the map heights above model ground, and reads the app hazards', () => {
    const hours = modelHours({ elevation: 50, hourly }, true, 0), h = hours.get(Date.parse('2025-06-01T12:00:00Z'))!;
    expect(hours.size).toBe(1);
    expect(h.hour).toMatchObject({ modelTerrainM: 50, wet: true, night: false, lowCloudPct: 70, pblAglM: 400, stars: null });
    expect(h.hour.spreadK).toBeCloseTo(0.5, 5);
    expect(h.hour.cloudBaseM).toBeCloseTo(52 + 62.5, 5);
    // 20 m between 10 m (5 m/s) and 80 m (6 m/s); 1000 hPa sits below ground and is dropped; 1000 m between 80 m and 1050 m.
    expect(h.hour.aloft[0]!.mps).toBeCloseTo(5 + 10 / 70, 5);
    expect(h.hour.aloft[5]!.fromDeg).toBeGreaterThan(180);
    expect(h.aloft750).toEqual(h.hour.aloft[4]);
    expect(h.hour.gustKmh).toBeCloseTo(36, 5);
    const icon = modelHours({ elevation: 50, hourly }, false, 1).get(Date.parse('2025-06-01T12:00:00Z'))!.hour;
    expect(icon.pblAglM).toBeNull();
    expect(icon.gustKmh).toBeLessThan(36);
  });
});

describe('helpers', () => {
  it('gives Wilson bounds and local hours across DST', () => {
    const [lo, hi] = wilson(2, 60);
    expect(lo).toBeCloseTo(0.0092, 3);
    expect(hi).toBeCloseTo(0.1136, 3);
    expect(wilson(0, 0)).toEqual([0, 1]);
    expect(localHour(Date.parse('2025-07-01T12:00:00Z'), 'Europe/Paris')).toEqual({ date: '2025-07-01', hour: 14 });
    expect(localHour(Date.parse('2025-01-01T12:00:00Z'), 'Europe/Paris')).toEqual({ date: '2025-01-01', hour: 13 });
    expect(localHour(Date.parse('2025-07-01T06:00:00Z'), 'America/Los_Angeles')).toEqual({ date: '2025-06-30', hour: 23 });
  });
});
