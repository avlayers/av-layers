// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { mountChartKey } from './chart-keys.ts';
import { SCENARIOS, scenarioNote } from './fixtures/scenarios.ts';
import { fixturesGalleryUrl, renderWindgramKey } from './windgram-key.ts';

describe('chart-keys, scenarioNote, and fixturesGalleryUrl', () => {
  it('mounts Windgram key with unique idPrefix, sanitizes hostile idPrefix, and omits Examples link', async () => {
    const pointHost = document.createElement('div');
    pointHost.innerHTML = renderWindgramKey('metric', { idPrefix: 'wg-1-key', storms: true }, 'paper');
    const guideHost = document.createElement('div');
    await mountChartKey(guideHost, 'windgram', 'metric', 'paper', false, { idPrefix: 'gd-windgram-key' });
    document.body.replaceChildren(pointHost, guideHost);

    expect(guideHost.querySelector('.wg-key-examples')).toBeNull();
    expect(guideHost.innerHTML).toContain('id="gd-windgram-key-cu"');
    expect(guideHost.innerHTML).toContain('url(#gd-windgram-key-cu)');
    expect(guideHost.innerHTML).toContain('id="gd-windgram-key-missing"');

    const ids = [...document.querySelectorAll('[id]')].map(el => el.id);
    expect(new Set(ids).size).toBe(ids.length);

    // Hostile characters in idPrefix are sanitized to safe SVG identifiers (zero injected elements/attributes).
    const hostileHost = document.createElement('div');
    await mountChartKey(hostileHost, 'windgram', 'metric', 'paper', false, { idPrefix: '"><img src=x onerror=alert(1)>' });
    expect(hostileHost.querySelector('img')).toBeNull();
    expect(hostileHost.querySelector('[onerror]')).toBeNull();
    expect(hostileHost.querySelector('linearGradient')!.id).toMatch(/^[a-zA-Z0-9_-]+$/);
    document.body.replaceChildren();
  });

  it('mounts WMO wind barb scale in active chart theme with 35 kt danger tier and hemisphere flip', async () => {
    const metricNorth = document.createElement('div');
    await mountChartKey(metricNorth, 'barbs', 'metric', 'navy', false);
    const items = metricNorth.querySelectorAll('.wg-barb-item');
    expect(items.length).toBe(7);
    expect(metricNorth.textContent).toContain('<5 km/h');
    expect(metricNorth.textContent).toContain('65 km/h');
    expect(metricNorth.querySelector('.wg-barb-danger')).not.toBeNull();
    expect(metricNorth.querySelector('svg.wg-barb-svg')?.getAttribute('data-wg-theme')).toBe('navy');

    const impSouth = document.createElement('div');
    await mountChartKey(impSouth, 'barbs', 'imperial', 'paper', true);
    expect(impSouth.textContent).toContain('<3 mph');
    expect(impSouth.textContent).toContain('58 mph');
    expect(impSouth.innerHTML).not.toBe(metricNorth.innerHTML);
  });

  it('mounts model-agnostic Meteogram key and Sounding key cleanly and honours AbortSignal', async () => {
    const sounding = document.createElement('div');
    await mountChartKey(sounding, 'sounding', 'imperial', 'navy', true);
    expect(sounding.textContent).toContain('Dew point');
    expect(sounding.textContent).toContain('Storm CAPE');

    const meteogram = document.createElement('div');
    await mountChartKey(meteogram, 'meteogram', 'metric', 'paper', false);
    expect(meteogram.textContent).toContain('Gust');
    expect(meteogram.textContent).not.toContain('Gust, hour max');
    expect(meteogram.textContent).not.toContain('interval mean');

    const aborted = document.createElement('div');
    const ac = new AbortController();
    ac.abort();
    await mountChartKey(aborted, 'windgram', 'metric', 'paper', false, { signal: ac.signal });
    expect(aborted.innerHTML).toBe('');
  });

  it('formats unit-aware scenario notes without knots, Celsius in imperial, statute-mile altitudes, or trailing periods', () => {
    for (const scenario of SCENARIOS) {
      const mNote = scenarioNote(scenario, 'metric');
      const iNote = scenarioNote(scenario, 'imperial');
      expect(mNote.length, scenario.id).toBeGreaterThan(10);
      expect(iNote.length, scenario.id).toBeGreaterThan(10);
      expect(mNote.endsWith('.'), scenario.id).toBe(false);
      expect(iNote.endsWith('.'), scenario.id).toBe(false);
      expect(mNote, scenario.id).not.toMatch(/\bkt\b/);
      expect(iNote, scenario.id).not.toMatch(/\bkt\b|°C|\bmi\b/);
    }
    const wave = SCENARIOS.find(s => s.id === 'mountain-wave')!;
    expect(scenarioNote(wave, 'imperial')).toContain('23,000 ft AGL');
    expect(scenarioNote(wave, 'imperial')).toContain('12,100 ft AGL');
    expect(scenarioNote(wave, 'imperial')).not.toContain('22,966');
    expect(scenarioNote(wave, 'metric')).toContain('7,000 m AGL');
    const fog = SCENARIOS.find(s => s.id === 'fog-burnoff')!;
    expect(scenarioNote(fog, 'imperial')).toContain('1,150 ft AGL');
  });

  it('builds fixtures gallery URLs preserving independent climb, wind, and chart theme overrides', () => {
    expect(fixturesGalleryUrl({ system: 'imperial', climb: 'm/s', wind: 'km/h' }, 'navy'))
      .toBe('/windgram-fixtures.html?units=imperial&climb=ms&wunit=kmh&theme=navy');
    expect(fixturesGalleryUrl({ system: 'metric', wind: 'mph' }))
      .toBe('/windgram-fixtures.html?units=metric&wunit=mph');
  });
});
