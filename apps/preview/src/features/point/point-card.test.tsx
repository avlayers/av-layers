import { expect, it } from 'vitest';
import { renderToString } from 'preact-render-to-string';
import { STAR_FLAG_STORM, STAR_FLAG_WET, type PointCardStars, type PointCardValues } from '@av/client';
import { pointHazard, roseLabel, StarBadge } from './point-card';

const values = { windFromDeg: 270, windMps: 5, gustMps: 9 } as PointCardValues;

it('says the ground wind and the launch sectors, and when the sectors come from terrain', () => {
  const sectors = 2 | 1 << 2 | 2 << 14;
  expect(roseLabel(values, 'metric')).toBe('Wind from the west, 18 km/h, gusts 32');
  expect(roseLabel(values, 'metric', sectors)).toBe('Wind from the west, 18 km/h, gusts 32. Good wind N, NW · possible NE');
  expect(roseLabel(values, 'metric', sectors, true)).toBe('Wind from the west, 18 km/h, gusts 32. Good wind N, NW · possible NE (from terrain)');
  expect(roseLabel(null, 'metric', 2)).toBe('Ground wind unavailable. Good wind N');
});

const stars = (over: Partial<PointCardStars>): PointCardStars => ({ status: 'valid', stars: 3.5, factor: 'climb', flags: 0, text: '3.5★ (limited by climb)', ...over });

it('shows the rating and the glyph of what limits it, none on a hazard', () => {
  const html = renderToString(<StarBadge stars={stars({})} />);
  expect(html).toContain('★3½');
  expect(html).toContain('title="3.5★ (limited by climb)"');
  expect(renderToString(<StarBadge stars={stars({ stars: 0.5, factor: 'height' })} />)).toContain('★½');
  expect(renderToString(<StarBadge stars={stars({ stars: 0, factor: 'no-thermals' })} />)).not.toContain('<svg');
  expect(renderToString(<StarBadge stars={stars({ stars: 2, factor: 'strong-thermals' })} />)).toContain('data-warn');
  expect(renderToString(<StarBadge stars={stars({ status: 'hazard', stars: null, factor: 'wind-aloft' })} />)).toBe('');
});

it('flags a wet rated hour and keeps a hazard\'s own glyph', () => {
  // The audit's wet 3½★ hour: the rain flag now shows on the card.
  expect(pointHazard(stars({ flags: STAR_FLAG_WET }))).toEqual({ glyphs: ['rain'], label: 'Rain', ring: false });
  expect(pointHazard(stars({ flags: STAR_FLAG_STORM }))).toEqual({ glyphs: ['storm'], label: 'Storm nearby', ring: true });
  expect(pointHazard(stars({ status: 'hazard', stars: null, factor: 'wind-aloft', flags: STAR_FLAG_WET }))).toEqual({ glyphs: ['wind-aloft', 'rain'], label: 'Wind aloft: strong wind aloft · Rain', ring: true });
  expect(pointHazard(stars({ status: 'hazard', stars: null, factor: null }))).toMatchObject({ glyphs: ['warn'], label: 'Hazard' });
  expect(pointHazard(stars({}))).toBeNull();
});
