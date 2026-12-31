import type { Hour } from '@av/air';

/** An hour without a forecast: every value is missing, so drawings show a gap. */
export const noHour = (at: number, hour: number, ground: number): Hour => ({
  at,
  hour,
  validAt: at,
  ground,
  rough: null,
  pressure: null,
  temp: null,
  dew: null,
  u: null,
  v: null,
  gust: null,
  rain: null,
  storm: null,
  risks: null,
  cape: null,
  stars: null,
  sight: null,
  cover: { all: null, low: null, mid: null, high: null },
  bands: { low: 2400, mid: 6000 },
  lift: { top: null, climb: null, base: null, cloudTop: null, clouds: null },
  levels: []
});
