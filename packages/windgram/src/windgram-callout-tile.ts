// The hover tile: a 204x74 grid of wind | climb over sky | weather cells.
// Cell content rules live in `windgram-callout-tile-cells.ts` and `windgram-callout-tile-weather.ts`.

import type { TileReading } from './scene-types.ts';
import {
  paintClimbCell,
  paintSkyCell,
  paintWindCell,
  TILE_VARIO_MAX_PX,
  tileConditions,
  type TileElements,
} from './windgram-callout-tile-cells.ts';
import { paintWeatherCell } from './windgram-callout-tile-weather.ts';
import { svgNumber as fmt, type DisplayUnits } from './windgram-format.ts';
import { setAttr, setText } from './windgram-svg-dom.ts';

interface TilePaint {
  readonly maxWidth?: number;
  readonly aglText: string;
  readonly mslText: string;
  readonly useTol: boolean;
  /** `compactTime` labels the header hour, such as `15:00` or `Sat 15:00`. */
  readonly telemetry: { readonly compactTime: string };
  readonly reading: TileReading;
  readonly unitSystem: DisplayUnits;
}

const TILE_WIDTH = 204;
const MAX_WIDTH = 288;
const HAZARD_CHAR_PX = 5.1;
const TILE_HEIGHT = 74;
const TILE_DIVIDER_X = 103;

export const tile2x2Renderer = {
  /** The point chart supplies its span overlay. The route uses the same crosshair and tile without a span. */
  renderSvg(span?: string): string {
    const oktas = [0, 1, 2, 3, 4]
      .map((i) => `<rect x="${fmt(7 + i * 9.4)}" y="51" width="7.6" height="5.6" rx="1.2" data-tile-okta="${i}" class="wg-tile-okta"/>`)
      .join('');
    const varioTicks = [0, 1, 2, 3]
      .map((i) => {
        const ty = fmt(42.5 - (i / 3) * TILE_VARIO_MAX_PX);
        return `<line x1="106.5" y1="${ty}" x2="108.5" y2="${ty}" class="wg-tile-vario-tick"/>`;
      })
      .join('');
    return (
      '<g class="wg-inspector" data-windgram-cursor="" visibility="hidden" aria-hidden="true">' +
      '<line data-cursor-vertical-halo=""/><line data-cursor-horizontal-halo=""/>' +
      '<line data-cursor-vertical=""/><line data-cursor-horizontal=""/>' +
      '<circle data-cursor-tol-ring="" r="6.5" visibility="hidden"/>' +
      '<circle data-cursor-point-halo="" r="7"/><circle data-cursor-point="" r="7"/>' +
      (span ? span + '<g data-cursor-readout="">' : '<g data-cursor-readout="" data-callout-variant="tile-2x2">') +
      `<rect data-cursor-back="" width="${TILE_WIDTH}" height="${TILE_HEIGHT}" rx="7.5" class="wg-tile-back"/>` +
      `<rect x="1" y="20" width="${TILE_DIVIDER_X - 1.5}" height="26" data-tile-wind-bg="" class="wg-tile-cell-tint"/>` +
      `<rect x="1" y="47" width="${TILE_DIVIDER_X - 1.5}" height="26" rx="3" data-tile-cloud-bg="" class="wg-tile-cell-tint"/>` +
      `<rect x="${TILE_DIVIDER_X + 0.5}" y="47" width="${TILE_WIDTH - TILE_DIVIDER_X - 1.5}" height="26" rx="3" data-tile-rain-bg="" class="wg-tile-cell-tint"/>` +
      `<line x1="0" y1="19.5" x2="${TILE_WIDTH}" y2="19.5" data-tile-div-top="" class="wg-tile-divider"/>` +
      `<line x1="0" y1="46.5" x2="${TILE_WIDTH}" y2="46.5" data-tile-div-mid="" class="wg-tile-divider"/>` +
      `<line x1="${TILE_DIVIDER_X}" y1="19.5" x2="${TILE_DIVIDER_X}" y2="${TILE_HEIGHT}" class="wg-tile-divider"/>` +
      `<rect x="4.5" y="3.8" width="31" height="12" rx="3.8" data-tile-badge-pill="" class="wg-tile-pill"/>` +
      `<text x="20" y="12.5" text-anchor="middle" data-cursor-badge="" class="wg-tile-badge"/>` +
      `<text x="39" y="13.2" data-tile-time="" class="wg-tile-time"/>` +
      `<text x="40" y="13.3" data-cursor-agl="" class="wg-tile-agl"/>` +
      `<text x="${TILE_WIDTH - 5.5}" y="13.2" text-anchor="end" data-cursor-msl="" class="wg-tile-msl"/>` +
      `<circle cx="16.5" cy="33" r="9" data-tile-gust-ring="" class="wg-tile-ring"/>` +
      `<circle cx="16.5" cy="33" r="6.6" data-tile-dial="" class="wg-tile-dial"/>` +
      `<line x1="16.5" y1="24" x2="16.5" y2="26.4" class="wg-tile-dial-tick"/>` +
      `<path d="M0 -4.6L3 3.8L0 1.9L-3 3.8Z" transform="translate(16.5 33)" data-tile-wind-arrow="" class="wg-tile-arrow"/>` +
      `<circle cx="16.5" cy="33" r="2.4" visibility="hidden" data-tile-wind-calm="" class="wg-tile-calm-dot"/>` +
      `<text x="29.5" y="31.5" data-tile-wind-speed="" class="wg-tile-val"/>` +
      `<text x="29.5" y="42" data-tile-wind-dir="" class="wg-tile-sub"/>` +
      varioTicks +
      `<rect x="109.5" y="24.5" width="3.8" height="${TILE_VARIO_MAX_PX}" rx="1.9" class="wg-tile-vario-track"/>` +
      `<rect x="109.5" y="42.5" width="3.8" height="0" rx="1.9" data-tile-climb-fill="" class="wg-tile-vario-fill"/>` +
      `<text x="117" y="31.5" data-tile-climb-val="" class="wg-tile-val"/>` +
      `<text x="117" y="42" data-tile-climb-sub="" class="wg-tile-sub"/>` +
      oktas +
      `<text x="56" y="56.1" data-tile-sky-code="" class="wg-tile-sky-code"/>` +
      `<text x="7" y="67.6" data-tile-cloud-text="" class="wg-tile-sub"/>` +
      `<text x="110" y="57.5" data-tile-temp="" class="wg-tile-val"/>` +
      `<text x="${TILE_WIDTH - 6}" y="57.2" text-anchor="end" data-tile-dewpoint="" class="wg-tile-td"/>` +
      `<path d="M113 61.6C113 61.6 110.3 64.9 110.3 66.5C110.3 68 111.5 69.2 113 69.2C114.5 69.2 115.7 68 115.7 66.5C115.7 64.9 113 61.6 113 61.6Z" visibility="hidden" data-tile-rain-icon="" class="wg-tile-drop"/>` +
      `<text x="110" y="68" data-tile-hazard="" class="wg-tile-sub"/>` +
      '<g data-cursor-airspace=""></g></g></g>'
    );
  },
  bind(svg: ParentNode | null) {
    const q = (name: string) => svg?.querySelector(`[data-${name}]`) ?? null;
    const badgePill = q('tile-badge-pill'), badge = q('cursor-badge');
    const timeEl = q('tile-time'), agl = q('cursor-agl'), msl = q('cursor-msl');
    const divTop = q('tile-div-top'), divMid = q('tile-div-mid'), rainIcon = q('tile-rain-icon');
    const el: TileElements = {
      back: q('cursor-back'), windBg: q('tile-wind-bg'), dial: q('tile-dial'), gustRing: q('tile-gust-ring'),
      windArrow: q('tile-wind-arrow'), windCalm: q('tile-wind-calm'), windSpeed: q('tile-wind-speed'), windDir: q('tile-wind-dir'),
      climbFill: q('tile-climb-fill'), climbVal: q('tile-climb-val'), climbSub: q('tile-climb-sub'),
      cloudBg: q('tile-cloud-bg'), oktas: [0, 1, 2, 3, 4].map(i => q(`tile-okta="${i}"`)), skyCodeEl: q('tile-sky-code'),
      cloudText: q('tile-cloud-text'), rainBg: q('tile-rain-bg'), tempEl: q('tile-temp'), dewpointEl: q('tile-dewpoint'),
      hazardEl: q('tile-hazard')
    };
    const { hazardEl, dewpointEl, rainBg, back } = el;

    return {
      paint({ maxWidth = MAX_WIDTH, aglText, mslText, useTol, telemetry: { compactTime }, reading, unitSystem }: TilePaint): { width: number; height: number } {
        setText(agl, aglText);
        setText(msl, mslText);
        // Header badge ('▲ TOL' vs 'ALT') + hovered hour timestamp
        setText(badge, useTol ? '▲ TOL' : 'ALT');
        setAttr(badge, 'class', useTol ? 'wg-tile-badge' : 'wg-tile-badge is-free');
        setAttr(badgePill, 'class', useTol ? 'wg-tile-pill' : 'wg-tile-pill is-free');
        setText(timeEl, compactTime);
        const aglX = compactTime ? Math.round(39 + compactTime.length * 5.3 + 6) : 40;
        setAttr(agl, 'x', String(aglX));

        const conditions = tileConditions(reading, useTol);
        const wind = paintWindCell(el, reading, unitSystem);
        const climb = paintClimbCell(el, reading, conditions, useTol, unitSystem);
        const sky = paintSkyCell(el, reading, conditions, useTol, unitSystem);
        const limit = Math.min(maxWidth, MAX_WIDTH);
        const rainX = 118.5, hazardChars = (limit - rainX) / HAZARD_CHAR_PX;
        paintWeatherCell(el, reading, conditions, useTol, unitSystem, { ...sky, ...wind, ...climb, hazardChars });

        const neededHeaderWidth = compactTime
          ? aglX + aglText.length * 6.4 + mslText.length * 5.4 + 18
          : aglText.length * 6.0 + mslText.length * 5.2 + 52;
        const hazardLen = (hazardEl?.textContent ?? '').length;
        const drop = conditions.hasRain && hazardLen <= hazardChars;
        const hazardX = drop ? rainX : 109;
        setAttr(rainIcon, 'visibility', drop ? 'visible' : 'hidden');
        setAttr(hazardEl, 'x', String(hazardX));
        const neededHazardWidth = hazardX + hazardLen * HAZARD_CHAR_PX + 8;
        const dynamicWidth = Math.max(TILE_WIDTH, Math.min(limit, Math.ceil(Math.max(neededHeaderWidth, neededHazardWidth))));
        setAttr(msl, 'x', String(fmt(dynamicWidth - 5.5)));
        setAttr(dewpointEl, 'x', String(fmt(dynamicWidth - 6)));
        setAttr(divTop, 'x2', String(dynamicWidth));
        setAttr(divMid, 'x2', String(dynamicWidth));
        setAttr(rainBg, 'width', String(fmt(dynamicWidth - TILE_DIVIDER_X - 1.5)));
        setAttr(back, 'width', String(dynamicWidth));
        setAttr(back, 'height', String(TILE_HEIGHT));
        return { width: dynamicWidth, height: TILE_HEIGHT };
      },
    };
  },
};
