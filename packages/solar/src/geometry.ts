import { LATITUDE_LIMIT_DEG, MINUTES_PER_DAY, MINUTES_PER_DEGREE } from './parameters.js';

export const DEG_TO_RAD = Math.PI / 180;
export const RAD_TO_DEG = 180 / Math.PI;

export const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export const mod = (value: number, divisor: number): number =>
  ((value % divisor) + divisor) % divisor;

export const solarLatitudeRad = (latitudeDeg: number): number =>
  clamp(latitudeDeg, -LATITUDE_LIMIT_DEG, LATITUDE_LIMIT_DEG) * DEG_TO_RAD;

export const solarHourAngleDeg = (baseSolarMinutes: number, longitudeDeg: number): number =>
  mod(baseSolarMinutes + MINUTES_PER_DEGREE * longitudeDeg, MINUTES_PER_DAY) / MINUTES_PER_DEGREE - 180;
