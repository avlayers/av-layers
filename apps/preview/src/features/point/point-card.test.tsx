import { expect, it } from 'vitest';
import { renderToString } from 'preact-render-to-string';
import { STAR_FLAG_STORM, STAR_FLAG_WET, type PointCardStars, type PointCardValues } from '@av/client';
import { roseLabel, Verdict } from './point-card';

const values = { windFromDeg: 270, windMps: 5, gustMps: 9 } as PointCardValues;

it('says the ground wind and the launch sectors, and when the sectors come from terrain', () => {
  const sectors = 2 | 1 << 2 | 2 << 14;
  expect(roseLabel(values, 'metric')).toBe('Wind from the west, 18 km/h, gusts 32');
  expect(roseLabel(values, 'metric', sectors)).toBe('Wind from the west, 18 km/h, gusts 32. Good wind N, NW · possible NE');
  expect(roseLabel(values, 'metric', sectors, true)).toBe('Wind from the west, 18 km/h, gusts 32. Good wind N, NW · possible NE (from terrain)');
  expect(roseLabel(null, 'metric', 2)).toBe('Ground wind unavailable. Good wind N');
});

const stars = (over: Partial<PointCardStars>): PointCardStars => ({ status: 'valid', stars: 3.5, factor: 'climb', flags: 0, text: '3.5★ (limited by climb)', ...over });
const verdict = (over: Partial<PointCardStars>) => renderToString(<Verdict stars={stars(over)} />);

it('shows the rating as the legend writes it, what limits it only in its title and label', () => {
  expect(verdict({})).toBe('<span class="point-stars" role="img" aria-label="3.5★ (limited by climb)" title="3.5★ (limited by climb)">3½★</span>');
  expect(verdict({ stars: 0.5, factor: 'height' })).toContain('½★');
  expect(verdict({ stars: 0, factor: 'no-thermals' })).toBe('');
  expect(verdict({ status: 'unavailable', stars: null })).toBe('');
});

it('flags a wet rated hour and keeps a hazard\'s own glyph, its words only in the label', () => {
  // The audit's wet 3½★ hour: the rain flag shows beside the stars.
  const wet = verdict({ flags: STAR_FLAG_WET });
  expect(wet).toContain('3½★');
  expect(wet).toContain('aria-label="Rain"');
  expect(wet).not.toContain('data-hazard');
  expect(verdict({ flags: STAR_FLAG_STORM })).toContain('aria-label="Storm nearby"');
  const hazard = verdict({ status: 'hazard', stars: null, factor: 'wind-aloft', flags: STAR_FLAG_WET });
  expect(hazard).not.toContain('★');
  expect(hazard).toContain('data-hazard');
  expect(hazard).toContain('aria-label="Wind aloft · Rain"');
  expect(verdict({ status: 'hazard', stars: null, factor: null })).toContain('aria-label="Hazard"');
});
