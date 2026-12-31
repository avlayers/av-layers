// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { CLIMB_BANDS, classifyParagliderWind } from '@av/contracts/units';
import { bindTile, tileMarkup, type TileReading } from './route-tile.ts';
import { mpsToKnots } from './windgram-format.ts';

const BLUE: TileReading = {
  heightM: 1500, speedKt: mpsToKnots(4.5), directionDeg: 270, estimatedClimbMps: 1.6, peakClimbMps: 2, thermalTopM: 2400,
  cloudBaseM: null, overdeveloped: false, cloudCapped: false, cloudCoverPercent: 35, precipMmHr: 0, noLift: false,
};
/** Cumulus from 2,200 to 3,450 m. */
const CUMULUS: TileReading = { ...BLUE, cloudBaseM: 2200, thermalTopM: 3450, cloudCapped: true, cloudCoverPercent: 38, peakClimbMps: 2.8 };

function tile() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'windgram');
  svg.innerHTML = tileMarkup();
  const paint = bindTile(svg), el = (name: string) => svg.querySelector(`[data-${name}]`)!;
  return {
    svg, el, paint: (reading: TileReading, useTol = false) => paint({ aglText: '500 m AGL', mslText: '2,000 m MSL', useTol, time: '', reading, unitSystem: 'metric' }),
    texts: (...names: string[]) => names.map(name => el(name).textContent),
  };
}

it('shows the wind, the climb, the sky and the weather of a blue column', () => {
  const { el, paint, texts, svg } = tile();
  expect(paint(BLUE)).toEqual({ width: 204, height: 74 });
  expect(texts('cursor-badge', 'tile-wind-speed', 'tile-wind-dir', 'tile-climb-val', 'tile-climb-sub', 'tile-sky-code', 'tile-cloud-text', 'tile-hazard'))
    .toEqual(['ALT', '16 km/h', 'W', '+1.6 m/s', '▲ Thermal', 'SKY 35%', 'Local RH — · Sky 35%', 'Dry']);
  expect(el('tile-wind-arrow').getAttribute('transform')).toBe('translate(16.5 33) rotate(90)');
  expect(el('tile-dial').getAttribute('style')).toBe('fill:#78ff78');
  expect(svg.querySelectorAll('.wg-tile-okta.is-lit')).toHaveLength(2);
  expect(el('tile-rain-icon').getAttribute('visibility')).toBe('hidden');
});

it('leaves what is unknown empty', () => {
  const { paint, texts } = tile();
  paint({ ...BLUE, speedKt: null, directionDeg: null, estimatedClimbMps: null, peakClimbMps: null, cloudCoverPercent: null, precipMmHr: null });
  expect(texts('tile-wind-speed', 'tile-wind-dir', 'tile-climb-val', 'tile-sky-code', 'tile-cloud-text', 'tile-hazard')).toEqual(['—', '—', '—', '', 'Sky —', 'Precip —']);
});

it('reads cumulus from below, at its base and inside, with the suck of a deep one', () => {
  const { el, paint, texts } = tile(), read = () => texts('tile-climb-sub', 'tile-sky-code', 'tile-cloud-text', 'tile-hazard');
  paint({ ...CUMULUS, heightM: 1850 });
  expect(read()).toEqual(['▲ Thermal', 'SCT 38%', 'RH — · Base +350 m', 'Dry']);
  paint({ ...CUMULUS, heightM: 2200 }, true);
  expect(read()).toEqual(['▲ Cu base', 'SCT 38%', 'Cu ↕ 1,250 m', '⚠ Cloud suck']);
  paint({ ...CUMULUS, heightM: 2650, estimatedClimbMps: 0 });
  expect(read()).toEqual(['☁ In Cu tower', 'SCT Cu', 'Cu ↕ 1,250 m', '⚠ Cloud suck']);
  expect(el('cursor-back').getAttribute('class')).toContain('is-danger');
  // The peak of a column is no climb at the cloud base.
  paint({ ...CUMULUS, heightM: 2200, estimatedClimbMps: 0.07999, peakClimbMps: 1.7 }, true);
  expect(texts('tile-climb-val', 'tile-climb-sub')).toEqual(['+1.7 m/s', '▲ Peak lift']);
});

it('colours wind and climb by their bands on the dark tile', () => {
  expect([null, 1, 5.5, 7.5, 13, 16, 26].map(classifyParagliderWind)).toEqual(['missing', 'calm', 'ok', 'moderate', 'caution', 'danger', 'pennant']);
  const { svg, paint } = tile(), host = document.createElement('div');
  // happy-dom applies SVG fills after removing the unsupported layer wrapper.
  const css = readFileSync(`${import.meta.dirname}/styles/route-section.css`, 'utf8').replace(/^[^]*?@layer features \{/, '').trimEnd().slice(0, -1);
  host.innerHTML = `<style>${css}</style>`;
  host.append(svg);
  document.body.append(host);
  const ink = (name: string) => getComputedStyle(svg.querySelector(`[data-${name}]`)!).getPropertyValue('fill');
  try {
    for (const [i, band] of CLIMB_BANDS.entries()) {
      paint({ ...BLUE, estimatedClimbMps: band.minMps + 0.1, speedKt: [1, 5, 13, 20, 30, 50][i]!, precipMmHr: 1 });
      expect(ink('tile-climb-fill')).toBe(band.color);
      expect(ink('tile-climb-val')).toBe('#f1f5f9');
      expect(ink('tile-wind-speed')).toBe('#f1f5f9');
    }
  } finally {
    host.remove();
  }
});
