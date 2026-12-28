// @vitest-environment happy-dom
import { h, render } from 'preact';
import { describe, expect, it } from 'vitest';
import { assessHour, type PointFrame } from '@av/client';
import { SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED } from '@av/contracts/layers';
import { STAR_CHECK_LOW_CLOUD } from '@av/soaring';
import { SKY_LABELS, type Sky } from '@av/windgram/sky';
import { createPointForecast } from '../../../../../packages/windgram/src/from-av-profile';
import { renderMeteogram } from '../../../../../packages/windgram/src/meteogram';
import { fixtureBuild } from '~tests/forecast-fixture';
import { starHour } from '~tests/hour-fixture';
import { createStartup } from '../../app/startup';
import { createPreviewStore } from '../../stores/app-store';
import { PointSky, pointSky, WeatherIcon } from './point-weather';

const build = fixtureBuild();
const frame = build.manifest.frames[0]!;

function makeFrame(
  rain?: number,
  cover?: number,
  storm?: number | null,
  temp?: number,
  extra: { dew?: number; low?: number; mid?: number; high?: number; support?: number; profile?: PointFrame['profile'] } = {},
): PointFrame {
  const layers: PointFrame['layers'] = {};
  const sample = (value: number | null, support = 0) => ({
    value,
    status: value === null ? ('unavailable' as const) : ('valid' as const),
    support,
    interpolated: true,
    surfaceId: 'gfs-native',
  });
  if (rain !== undefined) layers['precip-rate'] = sample(rain);
  if (cover !== undefined) layers['cloud-cover-total'] = sample(cover);
  if (storm !== undefined) layers['storm-level'] = sample(storm);
  if (temp !== undefined) layers['sfc-temp-c'] = sample(temp);
  if (extra.dew !== undefined) layers['sfc-dewpoint-c'] = sample(extra.dew);
  if (extra.low !== undefined) layers['cloud-cover-low'] = sample(extra.low);
  if (extra.mid !== undefined) layers['cloud-cover-mid'] = sample(extra.mid);
  if (extra.high !== undefined) layers['cloud-cover-high'] = sample(extra.high);
  if (extra.support !== undefined) layers['thermal-velocity'] = sample(1.8, extra.support);
  return { ...frame, layers, ...(extra.profile ? { profile: extra.profile } : {}) };
}

const label = (f: PointFrame | undefined, b = build) => SKY_LABELS[pointSky(f, null, b)];
const sky = (...args: Parameters<typeof makeFrame>) => label(makeFrame(...args));

describe('point weather', () => {
  it('requires precipitation and a valid sky sample before classifying all 6 dry-sky tiers and high cirrus', () => {
    expect(label(undefined)).toBe('Weather unavailable');
    expect(sky(undefined, 0)).toBe('Weather unavailable');
    expect(sky(0)).toBe('Weather unavailable');
    expect(sky(0, 0)).toBe('Clear sky');
    expect(sky(0, 20)).toBe('Mostly clear');
    expect(sky(0, 45)).toBe('Partly cloudy');
    expect(sky(0, 70)).toBe('Mostly cloudy');
    expect(sky(0, 90)).toBe('Overcast');

    expect(sky(0, 80, 0, 18, { low: 5, mid: 10, high: 80 })).toBe('High clouds');
    // Scalar SUPPORT_CUMULUS and SUPPORT_OVERDEVELOPED block High clouds even before profile pages arrive.
    expect(sky(0, 80, 0, 18, { low: 5, mid: 10, high: 80, support: SUPPORT_CUMULUS })).toBe('Mostly cloudy');
    expect(sky(0, 80, 0, 18, { low: 5, mid: 10, high: 80, support: SUPPORT_OVERDEVELOPED })).toBe('Mostly cloudy');

    // v15+ STAR_CHECK_LOW_CLOUD via build blocks High clouds and floors 20% cover at Partly cloudy.
    const v15Build = fixtureBuild({
      descriptors: {
        ...build.manifest.descriptors,
        layers: {
          ...build.manifest.descriptors.layers,
          'star-rating': { ...build.manifest.descriptors.layers['star-rating'], methodId: 'native-star-rating-v19' },
        },
      },
    });
    const lowCloudFrame: PointFrame = {
      ...starHour(3, 'climb', 0, { 'precip-rate': 0, 'cloud-cover-total': 20, 'storm-level': 0 }, STAR_CHECK_LOW_CLOUD),
      id: frame.id,
      validTime: frame.validTime,
      intervalStart: frame.intervalStart,
      intervalEnd: frame.intervalEnd,
    };
    expect(label(lowCloudFrame, v15Build)).toBe('Partly cloudy');
  });

  it('distinguishes Dry lightning (level 1), wet neighbourhood storms (level 2/3), showers, sleet and snow tiers', () => {
    expect(sky(0, 0, null)).toBe('Weather unavailable');
    expect(sky(0.2, 90, null)).toBe('Light rain');
    expect(sky(0.2, 45, 0)).toBe('Light rain showers');
    expect(sky(1.0, 90, 0, 8)).toBe('Rain');
    expect(sky(1.0, 0, 0, 2)).toBe('Rain showers');
    expect(sky(1.0, 45, 0, 8)).toBe('Rain showers');
    expect(sky(2.5)).toBe('Heavy rain');

    expect(sky(0.4, 90, 0, -2)).toBe('Light snow');
    expect(sky(1.2, 45, 0, -2)).toBe('Snow showers');
    expect(sky(2.0, 90, 0, -2)).toBe('Snow');
    expect(sky(3.0, 90, 0, 0.8, { dew: 0.6 })).toBe('Heavy snow');
    expect(sky(1.2, 90, 0, 2.0, { dew: 0.5 })).toBe('Sleet');

    // Level 1 is Dry lightning; Level 2/3 with 0 single-cell rain stays Thunderstorm (5 km neighbourhood wet core).
    expect(sky(0, 40, 1)).toBe('Dry lightning');
    expect(sky(0, 40, 2)).toBe('Thunderstorm');
    expect(sky(0.8, 45, 2)).toBe('Thundershowers');
    expect(sky(5, 80, 2)).toBe('Thunderstorm');
  });

  it('agrees identically between pointSky and Meteogram across dry cirrus, ice altostratus, showers, and storms, and suppresses duplicate AT <title>', () => {
    const cases: PointFrame[] = [
      makeFrame(0, 80, 0, 16, {
        low: 5,
        profile: {
          status: 'valid',
          modelTerrainM: 400,
          surfacePressureHpa: 965,
          levels: [
            { pressureHpa: 900, heightM: 950, temperatureC: 15, dewPointC: 0, uWindMps: 0, vWindMps: -4, omegaPaS: null },
            { pressureHpa: 750, heightM: 2500, temperatureC: 5, dewPointC: -12, uWindMps: 0, vWindMps: -7, omegaPaS: null },
            { pressureHpa: 550, heightM: 4850, temperatureC: -12, dewPointC: -28, uWindMps: 0, vWindMps: -11, omegaPaS: null },
            { pressureHpa: 400, heightM: 7150, temperatureC: -26, dewPointC: -42, uWindMps: 0, vWindMps: -16, omegaPaS: null },
          ],
        },
      }),
      makeFrame(0, 85, 0, 12, {
        low: 0,
        profile: {
          status: 'valid',
          modelTerrainM: 400,
          surfacePressureHpa: 965,
          levels: [
            { pressureHpa: 900, heightM: 950, temperatureC: 11, dewPointC: -4, uWindMps: 0, vWindMps: -4, omegaPaS: null },
            { pressureHpa: 750, heightM: 2500, temperatureC: 1, dewPointC: -14, uWindMps: 0, vWindMps: -7, omegaPaS: null },
            { pressureHpa: 550, heightM: 4850, temperatureC: -24, dewPointC: -26.5, uWindMps: 0, vWindMps: -11, omegaPaS: null },
            { pressureHpa: 400, heightM: 7150, temperatureC: -34, dewPointC: -48, uWindMps: 0, vWindMps: -16, omegaPaS: null },
          ],
        },
      }),
      makeFrame(0.8, 45, 2, 18),
      makeFrame(0, 40, 1, 22),
      makeFrame(0, 80, 0, 16, {
        low: 5,
        mid: 0,
        high: 80,
        profile: {
          status: 'valid',
          modelTerrainM: 400,
          surfacePressureHpa: 965,
          levels: [
            { pressureHpa: 900, heightM: 950, temperatureC: 15, dewPointC: 0, uWindMps: 0, vWindMps: -4, omegaPaS: null },
            { pressureHpa: 750, heightM: 2500, temperatureC: 5, dewPointC: -12, uWindMps: 0, vWindMps: -7, omegaPaS: null },
            { pressureHpa: 550, heightM: 4850, temperatureC: -12, dewPointC: -28, uWindMps: 0, vWindMps: -11, omegaPaS: null },
            { pressureHpa: 400, heightM: 7150, temperatureC: -26, dewPointC: -42, uWindMps: 0, vWindMps: -16, omegaPaS: null },
            { pressureHpa: 300, heightM: 9200, temperatureC: -42, dewPointC: -43, uWindMps: 0, vWindMps: -22, omegaPaS: null },
            { pressureHpa: 250, heightM: 10350, temperatureC: -50, dewPointC: -51, uWindMps: 0, vWindMps: -26, omegaPaS: null },
          ],
        },
      }),
      makeFrame(1.5, 95, 0, -3, {
        dew: -3.5,
        profile: {
          status: 'valid',
          modelTerrainM: 500,
          surfacePressureHpa: 955,
          levels: [
            { pressureHpa: 910, heightM: 900, temperatureC: 2.0, dewPointC: 1.5, uWindMps: 0, vWindMps: -5, omegaPaS: null },
            { pressureHpa: 800, heightM: 2000, temperatureC: -3.0, dewPointC: -4.0, uWindMps: 0, vWindMps: -8, omegaPaS: null },
          ],
        },
      }),
    ];
    expect(pointSky(cases.at(-2), assessHour(cases.at(-2)!, build), build)).toBe('high');
    expect(pointSky(cases.at(-1), assessHour(cases.at(-1)!, build), build)).toBe('sleet');
    for (const f of cases) {
      const expected = pointSky(f, assessHour(f, build), build);
      const fc = createPointForecast(build, { lat: 40, lon: -105 }, { timeZone: 'UTC' })([{ id: f.id, validTime: f.validTime }], new Map([[f.id, f]]));
      const mg = renderMeteogram({
        hours: fc.hours,
        axis: [f.validTime],
        days: [{ key: f.validTime.slice(0, 10), daylight: null }],
        timeZone: 'UTC',
        width: 600,
        height: 320,
        system: 'metric',
        theme: 'window',
        southernHemisphere: false,
        frame: () => f,
        build,
        idPrefix: 'eq',
      });
      const mgSky = /data-sky="([^"]+)"/.exec(mg.svg)?.[1];
      expect(mgSky).toBe(expected);
    }

    // WeatherIcon renders all 20 states with aria-hidden <title>, flex: none, and PointSky honors explicit frame={undefined}.
    const host = document.createElement('div');
    for (const id of Object.keys(SKY_LABELS) as Sky[]) {
      render(h(WeatherIcon, { sky: id, night: false, size: 26 }), host);
      const svgEl = host.querySelector('svg')!;
      expect(svgEl.getAttribute('data-sky')).toBe(id);
      expect(svgEl.getAttribute('aria-label')).toBe(SKY_LABELS[id]);
      expect(svgEl.classList.contains('glyph')).toBe(true);
      expect(svgEl.querySelector('title')?.getAttribute('aria-hidden')).toBe('true');
    }

    const store = createPreviewStore(createStartup('', null, false).initial);
    const validMs = Date.parse(frame.validTime);
    store.writer.point({
      open: true,
      at: { lat: 40, lon: -105 },
      validMs,
      seriesBuild: build,
      series: { layers: [], siteTerrain: null, frames: [makeFrame(0, 0, 0, 20)] },
    });
    render(h(PointSky, { point: store.view.point.value, frame: undefined, size: 26 }), host);
    expect(host.querySelector('svg')?.getAttribute('data-sky')).toBe('unknown');
  });
});
