import { describe, expect, it } from 'vitest';
import { PRODUCTS } from '@av/contracts/models';
import {
  detectActualReader,
  estimateProductionLayoutCost,
  parseServerTiming,
  summarizeStats
} from './route-reuse-study.js';

describe('route-reuse-study helpers', () => {
  it('computes exact median and nearest-rank p95 across odd and even sample counts', () => {
    const twentyOne = Array.from({ length: 21 }, (_, i) => (i + 1) * 10);
    const s21 = summarizeStats(twentyOne);
    expect(s21.n).toBe(21);
    expect(s21.min).toBe(10);
    expect(s21.median).toBe(110);
    // ceil(0.95 * 21) = 20 -> 20th value (index 19) = 200
    expect(s21.p95).toBe(200);
    expect(s21.max).toBe(210);

    const four = [40, 10, 30, 20];
    const s4 = summarizeStats(four);
    expect(s4.median).toBe(25);
    expect(s4.p95).toBe(40);
  });

  it('parses real API Server-Timing headers and detects route-weather, series, series+frames, frames, and none', () => {
    const rwHeader = 'worker;dur=18.42, admit;dur=1.20, r2;dur=3.10, estimate-cache;dur=0.15, lattice;dur=5.40, airspace;dur=2.10, solve;dur=11.00, route-weather';
    const parsedRw = parseServerTiming(rwHeader);
    expect(parsedRw).toEqual({
      workerMs: 18.42,
      admitMs: 1.2,
      r2Ms: 3.1,
      estimateCacheMs: 0.15,
      latticeMs: 5.4,
      airspaceMs: 2.1,
      solveMs: 11,
      routeWeather: true,
      series: false
    });
    expect(detectActualReader(rwHeader, ['route-weather/v2/icon-eu/b/index.bin'])).toBe('route-weather');

    // Pure series also reads static overview terrain from map-data without counting as frame fallback.
    const serHeader = 'worker;dur=42.0, lattice;dur=20.0, solve;dur=15.0, series';
    const parsedSer = parseServerTiming(serHeader);
    expect(parsedSer.series).toBe(true);
    expect(parsedSer.routeWeather).toBe(false);
    expect(
      detectActualReader(serHeader, [
        'series/v1/icon-eu/b/lift-2/0/0-0.bin',
        'builds/icon-eu/b/map-data/h001/field-overview-terrain-m-0.bin'
      ])
    ).toBe('series');

    // Mixed fallback when series prunes mid-request and remaining windows read non-terrain map-data .bin shards.
    expect(
      detectActualReader(serHeader, [
        'series/v1/icon-eu/b/lift-2/0/0-0.bin',
        'builds/icon-eu/b/map-data/h001/lift-2-0.bin'
      ])
    ).toBe('series+frames');

    expect(detectActualReader('worker;dur=60.0, lattice;dur=40.0, solve;dur=12.0', ['builds/rrfs/b/map-data/h001/lift-1-0.bin'])).toBe('frames');
    expect(detectActualReader('worker;dur=1.0, admit;dur=0.5', ['catalog/icon-eu/latest.json'])).toBe('none');
  });

  it('sizes full-grid route-weather and series layouts across all configured products', () => {
    const rows = estimateProductionLayoutCost(PRODUCTS, {
      global: 0.22,
      regionalStride1: 0.22,
      regionalPooled: 0.22
    });
    expect(rows).toHaveLength(PRODUCTS.length);
    const gfs = rows.find(r => r.modelId === 'gfs')!;
    expect(gfs.routeWeatherMode).toBe('global');
    expect(gfs.routeWeatherTile).toBe(16);
    expect(gfs.routeWeatherWindowHours).toBe(24);
    expect(gfs.seriesEligibleProd).toBe(true);
    const iconEu = rows.find(r => r.modelId === 'icon-eu')!;
    expect(iconEu.routeWeatherMode).toBe('regional');
    expect(iconEu.routeWeatherTile).toBe(32);
    expect(iconEu.routeWeatherWindowHours).toBe(6);
    expect(iconEu.seriesEligibleProd).toBe(true);
    const rrfs = rows.find(r => r.modelId === 'rrfs')!;
    expect(rrfs.routeWeatherMode).toBe('regional');
    expect(rrfs.routeWeatherWindowHours).toBe(4);
    expect(rrfs.seriesEligibleProd).toBe(false);
    expect(rows.every(r => r.routeWeatherParts > 0 && r.routeWeatherMonthlyStorageUsd >= 0)).toBe(true);
  });
});
