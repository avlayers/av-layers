import { describe, expect, it } from 'vitest';
import type { DisplayUnits } from '@av/client';
import { UNFLYABLE_CAUSES, type UnflyableDetail, type UnflyableReason } from '@av/contracts/xc-route';
import type { SuggestedXcRoute } from '@av/contracts/xc-route';
import { formatUnflyable, xcTaskCue } from './xc-choices';

const METRIC: DisplayUnits = { system: 'metric' };
const IMPERIAL: DisplayUnits = { system: 'imperial' };
const NZ_MIXED: DisplayUnits = { system: 'imperial', wind: 'km/h', climb: 'm/s' };

describe('formatUnflyable', () => {
  it('formats all 14 causes (start and corridor) within the 23-char tooltip cap across unit systems', () => {
    const cases: readonly (readonly [UnflyableDetail, DisplayUnits, string | null, string, 'hazard' | 'muted'])[] = [
      [{ cause: 'airspace-surface', scope: 'start' }, METRIC, 'no-go', 'Airspace', 'hazard'],
      [{ cause: 'airspace-surface', scope: 'corridor' }, METRIC, 'no-go', 'Airspace nearby', 'hazard'],
      [{ cause: 'airspace-ceiling', scope: 'start', ceilingM: 1981, ceilingDatum: 'MSL' }, IMPERIAL, 'airspace', 'Airspace 6,500 ft', 'hazard'],
      [{ cause: 'airspace-ceiling', scope: 'start', ceilingM: 1981, ceilingDatum: 'MSL' }, METRIC, 'airspace', 'Airspace 1,980 m', 'hazard'],
      [{ cause: 'airspace-ceiling', scope: 'start', ceilingM: 1981, ceilingDatum: 'MSL' }, NZ_MIXED, 'airspace', 'Airspace 6,500 ft', 'hazard'],
      [{ cause: 'airspace-ceiling', scope: 'start', flightLevel: 75 }, METRIC, 'airspace', 'Airspace FL75', 'hazard'],
      [{ cause: 'airspace-ceiling', scope: 'start', ceilingM: 152, ceilingDatum: 'AGL' }, IMPERIAL, 'airspace', 'Airspace 500 ft AGL', 'hazard'],
      [{ cause: 'airspace-ceiling', scope: 'start', ceilingM: 152, ceilingDatum: 'AGL' }, METRIC, 'airspace', 'Airspace 150 m AGL', 'hazard'],
      [{ cause: 'airspace-ceiling', scope: 'start', ceilingM: -278, ceilingDatum: 'MSL' }, METRIC, 'airspace', 'Airspace -280 m', 'hazard'],
      [{ cause: 'airspace-ceiling', scope: 'corridor' }, METRIC, 'airspace', 'Airspace nearby', 'hazard'],
      [{ cause: 'storm', scope: 'start' }, METRIC, 'storm', 'Storm', 'hazard'],
      [{ cause: 'storm', scope: 'corridor' }, METRIC, 'storm', 'Storm nearby', 'hazard'],
      [{ cause: 'rain', scope: 'start' }, METRIC, 'rain', 'Precip', 'hazard'],
      [{ cause: 'rain', scope: 'corridor' }, METRIC, 'rain', 'Precip nearby', 'hazard'],
      [{ cause: 'low-cloud', scope: 'start' }, METRIC, 'clouds', 'Low cloud', 'hazard'],
      [{ cause: 'low-cloud', scope: 'corridor' }, METRIC, 'clouds', 'Low cloud nearby', 'hazard'],
      [{ cause: 'gusts', scope: 'start', windKmh: 60 }, METRIC, 'gust', 'Gusts 60 km/h', 'hazard'],
      [{ cause: 'gusts', scope: 'start', windKmh: 60 }, IMPERIAL, 'gust', 'Gusts 38 mph', 'hazard'],
      [{ cause: 'gusts', scope: 'start', windKmh: 60 }, NZ_MIXED, 'gust', 'Gusts 60 km/h', 'hazard'],
      [{ cause: 'gusts', scope: 'corridor', windKmh: 65 }, METRIC, 'gust', 'Gusts nearby', 'hazard'],
      [{ cause: 'wind-aloft', scope: 'start', windKmh: 65 }, METRIC, 'wind-aloft', 'Wind aloft 65 km/h', 'hazard'],
      [{ cause: 'wind-aloft', scope: 'start', windKmh: 65 }, IMPERIAL, 'wind-aloft', 'Wind aloft 40 mph', 'hazard'],
      [{ cause: 'wind-aloft', scope: 'start', windKmh: 65 }, NZ_MIXED, 'wind-aloft', 'Wind aloft 65 km/h', 'hazard'],
      [{ cause: 'wind-aloft', scope: 'corridor', windKmh: 72 }, METRIC, 'wind-aloft', 'Wind aloft nearby', 'hazard'],
      [{ cause: 'hazard', scope: 'start' }, METRIC, 'warn', 'Hazard at start', 'hazard'],
      [{ cause: 'hazard', scope: 'corridor' }, METRIC, 'warn', 'Hazard nearby', 'hazard'],
      [{ cause: 'low-top', scope: 'start' }, METRIC, 'lift', 'Low ceiling', 'muted'],
      [{ cause: 'no-lift', scope: 'start' }, METRIC, 'climb', 'No lift', 'muted'],
      [{ cause: 'no-route', scope: 'corridor' }, METRIC, 'xc-distance', 'No XC route', 'muted'],
      [{ cause: 'unavailable' }, METRIC, 'info', 'No forecast', 'muted'],
      [{ cause: 'outside-domain' }, METRIC, 'info', 'Outside coverage', 'muted'],
      [{ cause: 'no-daylight' }, METRIC, null, 'Night', 'muted']
    ];
    const covered = new Set<string>();
    for (const [detail, units, glyph, label, tone] of cases) {
      covered.add(detail.cause);
      const out = formatUnflyable({ unflyableReason: tone === 'hazard' ? 'hazard' : 'no-lift', unflyableDetail: detail }, units);
      expect(out).toEqual({ glyph, label, text: label, tone });
      expect(out.label.length).toBeLessThanOrEqual(23);
    }
    expect([...covered].sort()).toEqual([...UNFLYABLE_CAUSES].sort());

    // Trailing validTime surfaces local HH:MM visibly in text while keeping compact label <= 23 chars.
    const trailing = formatUnflyable(
      { unflyableReason: 'hazard', unflyableDetail: { cause: 'gusts', scope: 'start', windKmh: 61, validTime: '2026-12-30T00:00:00.000Z' } },
      NZ_MIXED,
      'Pacific/Auckland'
    );
    expect(trailing).toEqual({ glyph: 'gust', label: 'Gusts 61 km/h', text: 'Gusts 61 km/h · 13:00', tone: 'hazard' });
    const utcFallback = formatUnflyable(
      { unflyableReason: 'hazard', unflyableDetail: { cause: 'gusts', scope: 'start', windKmh: 61, validTime: '2026-12-30T00:00:00.000Z' } },
      METRIC
    );
    expect(utcFallback.text).toBe('Gusts 61 km/h · 00:00 UTC');
  });

  it('degrades cleanly to unflyableReason when unflyableDetail is omitted', () => {
    const legacy: readonly (readonly [UnflyableReason | null, string | null, string, 'hazard' | 'muted'])[] = [
      ['hazard', 'warn', 'Hazard at start', 'hazard'],
      ['no-lift', 'climb', 'No lift', 'muted'],
      ['unavailable', 'info', 'No forecast', 'muted'],
      ['outside-domain', 'info', 'Outside coverage', 'muted'],
      ['no-daylight', null, 'Night', 'muted'],
      [null, 'info', 'No forecast', 'muted']
    ];
    for (const [unflyableReason, glyph, label, tone] of legacy) {
      expect(formatUnflyable({ unflyableReason }, METRIC)).toEqual({ glyph, label, text: label, tone });
    }
  });

  it('names where the forecast ends in place of a weak-day cause or Tight window (#2370)', () => {
    const forecastEndsAt = '2026-07-15T12:00:00.000Z';
    expect(formatUnflyable({ unflyableReason: 'no-lift', unflyableDetail: { cause: 'no-lift', scope: 'start' }, forecastEndsAt }, METRIC, 'Europe/Zurich'))
      .toEqual({ glyph: null, label: 'Forecast ends 14:00', text: 'Forecast ends 14:00', tone: 'muted' });
    expect(formatUnflyable({ unflyableReason: 'no-lift', unflyableDetail: { cause: 'no-route', scope: 'corridor' }, forecastEndsAt }, METRIC).text).toBe('Forecast ends 12:00 UTC');
    expect(formatUnflyable({ unflyableReason: 'hazard', unflyableDetail: { cause: 'storm', scope: 'start' }, forecastEndsAt }, METRIC).label).toBe('Storm');
    const found = { domainClipped: false, robustLate30m: false } as SuggestedXcRoute;
    expect(xcTaskCue(found)).toEqual(['warn', 'Tight window']);
    expect(xcTaskCue({ ...found, robustLate30m: true }, forecastEndsAt, 'Europe/Zurich')).toEqual(['clock', 'Forecast ends 14:00']);
    expect(xcTaskCue({ ...found, domainClipped: true }, forecastEndsAt)).toEqual(['grid-edge', 'Model edge']);
  });
});
