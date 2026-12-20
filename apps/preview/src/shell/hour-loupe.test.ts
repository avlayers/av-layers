import { describe, expect, it } from 'vitest';
import type { PointFrame } from '@av/client';
import { skyKindOf } from './hour-loupe';

const frameWith = (layers: Record<string, number | null>): PointFrame => ({ layers } as unknown as PointFrame);

describe('skyKindOf', () => {
  it('returns unknown when frame, precip, or all cloud bands are missing', () => {
    expect(skyKindOf(null)).toBe('unknown');
    expect(skyKindOf(frameWith({ 'cloud-cover-total': 0 }))).toBe('unknown');
    expect(skyKindOf(frameWith({ 'precip-rate': 0 }))).toBe('unknown');
    expect(skyKindOf(frameWith({ 'precip-rate': 0, 'cloud-cover-total': null }))).toBe('unknown');
  });

  it('classifies clear, partly, cloudy, rain, heavy, and storm states when inputs are present', () => {
    expect(skyKindOf(frameWith({ 'precip-rate': 0, 'cloud-cover-total': 10 }))).toBe('clear');
    expect(skyKindOf(frameWith({ 'precip-rate': 0, 'cloud-cover-total': 45 }))).toBe('partly');
    expect(skyKindOf(frameWith({ 'precip-rate': 0, 'cloud-cover-total': 85 }))).toBe('cloudy');
    expect(skyKindOf(frameWith({ 'precip-rate': 0.5 }))).toBe('rain');
    expect(skyKindOf(frameWith({ 'precip-rate': 3.2 }))).toBe('heavy');
    expect(skyKindOf(frameWith({ 'precip-rate': 1.5, 'cape-jkg': 800 }))).toBe('storm');
  });
});
