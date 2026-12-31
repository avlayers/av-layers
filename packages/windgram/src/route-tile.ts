// The route cursor's tile: a 204x74 grid of wind | climb over sky | weather cells.

import { WEATHER_DISPLAY } from '@av/contracts/weather';
import { baseUnitSystem, formatNumber } from '@av/client';
import { SHEARED_LIFT } from '@av/soaring/parameters';
import { CLIMB_BANDS, classifyParagliderWind, windBarbSpeedColor } from '@av/contracts/units';
import { CLEAR_SKY_MAX_PERCENT, CU_BASE_INSET_M, CU_TOP_TOLERANCE_M, skyCoverageCode } from './windgram-clouds.ts';
import { clamp, compass16, convertQuantity, formatClimbRate, formatQuantity, knotsToMps, svgNumber as fmt, unitLabel, type DisplayUnits } from './windgram-format.ts';
import { setAttr, setText } from './windgram-svg-dom.ts';

/** The air at one height of one column. Heights are m MSL; null is unknown. */
export interface TileReading {
  readonly heightM: number;
  readonly speedKt: number | null;
  readonly directionDeg: number | null;
  readonly estimatedClimbMps: number | null;
  readonly peakClimbMps: number | null;
  readonly thermalTopM: number | null;
  readonly cloudBaseM: number | null;
  readonly overdeveloped: boolean;
  /** Lift reaches the cloud base. */
  readonly cloudCapped: boolean;
  readonly cloudCoverPercent: number | null;
  readonly precipMmHr: number | null;
  /** The model gives this column no lift, so an empty climb reads 'No thermal'; else it reads '—'. */
  readonly noLift: boolean;
}

interface TilePaint {
  readonly aglText: string;
  readonly mslText: string;
  /** The cursor sits on the top of lift. */
  readonly useTol: boolean;
  /** The arrival, such as `15:00` or `Sat 15:00`. */
  readonly time: string;
  readonly reading: TileReading;
  readonly unitSystem: DisplayUnits;
}

const WIDTH = 204, MAX_WIDTH = 288, HEIGHT = 74, DIVIDER_X = 103, HAZARD_CHAR_PX = 5.1;
const VARIO_MAX_PX = 18, VARIO_FULL_MPS = 5;
const CU_SNAP_TOLERANCE_M = 2, CAP_DROP_M = 25, MIN_CAPPED_CLIMB_MPS = 0.08, MIN_TOWER_DEPTH_M = 50;
const CLOUD_LOOKAHEAD_M = 4000, CLOUD_LOOKBELOW_M = 2500;
/** Half of the smallest displayed tenth of a metre per second. */
const MIN_SHOWN_CLIMB_MPS = 0.05;

/** The crosshair and the tile, hidden until the first paint. */
export function tileMarkup(): string {
  const oktas = [0, 1, 2, 3, 4].map(i => `<rect x="${fmt(7 + i * 9.4)}" y="51" width="7.6" height="5.6" rx="1.2" data-tile-okta="${i}" class="wg-tile-okta"/>`).join('');
  const varioTicks = [0, 1, 2, 3].map(i => {
    const y = fmt(42.5 - (i / 3) * VARIO_MAX_PX);
    return `<line x1="106.5" y1="${y}" x2="108.5" y2="${y}" class="wg-tile-vario-tick"/>`;
  }).join('');
  return '<g class="wg-inspector" data-windgram-cursor="" visibility="hidden" aria-hidden="true">' +
    '<line data-cursor-vertical-halo=""/><line data-cursor-horizontal-halo=""/>' +
    '<line data-cursor-vertical=""/><line data-cursor-horizontal=""/>' +
    '<circle data-cursor-tol-ring="" r="6.5" visibility="hidden"/>' +
    '<circle data-cursor-point-halo="" r="7"/><circle data-cursor-point="" r="7"/>' +
    '<g data-cursor-readout="">' +
    `<rect data-cursor-back="" width="${WIDTH}" height="${HEIGHT}" rx="7.5" class="wg-tile-back"/>` +
    `<rect x="1" y="20" width="${DIVIDER_X - 1.5}" height="26" data-tile-wind-bg="" class="wg-tile-cell-tint"/>` +
    `<rect x="1" y="47" width="${DIVIDER_X - 1.5}" height="26" rx="3" data-tile-cloud-bg="" class="wg-tile-cell-tint"/>` +
    `<rect x="${DIVIDER_X + 0.5}" y="47" width="${WIDTH - DIVIDER_X - 1.5}" height="26" rx="3" data-tile-rain-bg="" class="wg-tile-cell-tint"/>` +
    `<line x1="0" y1="19.5" x2="${WIDTH}" y2="19.5" data-tile-div-top="" class="wg-tile-divider"/>` +
    `<line x1="0" y1="46.5" x2="${WIDTH}" y2="46.5" data-tile-div-mid="" class="wg-tile-divider"/>` +
    `<line x1="${DIVIDER_X}" y1="19.5" x2="${DIVIDER_X}" y2="${HEIGHT}" class="wg-tile-divider"/>` +
    `<rect x="4.5" y="3.8" width="31" height="12" rx="3.8" data-tile-badge-pill="" class="wg-tile-pill"/>` +
    `<text x="20" y="12.5" text-anchor="middle" data-cursor-badge="" class="wg-tile-badge"/>` +
    `<text x="39" y="13.2" data-tile-time="" class="wg-tile-time"/>` +
    `<text x="40" y="13.3" data-cursor-agl="" class="wg-tile-agl"/>` +
    `<text x="${WIDTH - 5.5}" y="13.2" text-anchor="end" data-cursor-msl="" class="wg-tile-msl"/>` +
    `<circle cx="16.5" cy="33" r="9" data-tile-gust-ring="" class="wg-tile-ring"/>` +
    `<circle cx="16.5" cy="33" r="6.6" data-tile-dial="" class="wg-tile-dial"/>` +
    `<line x1="16.5" y1="24" x2="16.5" y2="26.4" class="wg-tile-dial-tick"/>` +
    `<path d="M0 -4.6L3 3.8L0 1.9L-3 3.8Z" transform="translate(16.5 33)" data-tile-wind-arrow="" class="wg-tile-arrow"/>` +
    `<circle cx="16.5" cy="33" r="2.4" visibility="hidden" data-tile-wind-calm="" class="wg-tile-calm-dot"/>` +
    `<text x="29.5" y="31.5" data-tile-wind-speed="" class="wg-tile-val"/>` +
    `<text x="29.5" y="42" data-tile-wind-dir="" class="wg-tile-sub"/>` +
    varioTicks +
    `<rect x="109.5" y="24.5" width="3.8" height="${VARIO_MAX_PX}" rx="1.9" class="wg-tile-vario-track"/>` +
    `<rect x="109.5" y="42.5" width="3.8" height="0" rx="1.9" data-tile-climb-fill="" class="wg-tile-vario-fill"/>` +
    `<text x="117" y="31.5" data-tile-climb-val="" class="wg-tile-val"/>` +
    `<text x="117" y="42" data-tile-climb-sub="" class="wg-tile-sub"/>` +
    oktas +
    `<text x="56" y="56.1" data-tile-sky-code="" class="wg-tile-sky-code"/>` +
    `<text x="7" y="67.6" data-tile-cloud-text="" class="wg-tile-sub"/>` +
    `<path d="M113 61.6C113 61.6 110.3 64.9 110.3 66.5C110.3 68 111.5 69.2 113 69.2C114.5 69.2 115.7 68 115.7 66.5C115.7 64.9 113 61.6 113 61.6Z" visibility="hidden" data-tile-rain-icon="" class="wg-tile-drop"/>` +
    `<text x="110" y="68" data-tile-hazard="" class="wg-tile-sub"/>` +
    '<g data-cursor-airspace=""></g></g></g>';
}

/** Binds the tile in `svg`; the result paints a reading and returns the tile's size, px. */
export function bindTile(svg: ParentNode | null) {
  const q = (name: string) => svg?.querySelector(`[data-${name}]`) ?? null;
  const el = {
    back: q('cursor-back'), badgePill: q('tile-badge-pill'), badge: q('cursor-badge'), time: q('tile-time'), agl: q('cursor-agl'), msl: q('cursor-msl'),
    divTop: q('tile-div-top'), divMid: q('tile-div-mid'),
    windBg: q('tile-wind-bg'), ring: q('tile-gust-ring'), dial: q('tile-dial'), arrow: q('tile-wind-arrow'), calm: q('tile-wind-calm'),
    speed: q('tile-wind-speed'), direction: q('tile-wind-dir'),
    climbFill: q('tile-climb-fill'), climb: q('tile-climb-val'), climbSub: q('tile-climb-sub'),
    cloudBg: q('tile-cloud-bg'), oktas: [0, 1, 2, 3, 4].map(i => q(`tile-okta="${i}"`)), sky: q('tile-sky-code'), cloud: q('tile-cloud-text'),
    rainBg: q('tile-rain-bg'), rainIcon: q('tile-rain-icon'), hazard: q('tile-hazard')
  };

  /** Returns the class of the tile's border. */
  function paintWind({ speedKt, directionDeg }: TileReading, units: DisplayUnits): string {
    const speedMps = speedKt === null ? null : knotsToMps(speedKt), tier = classifyParagliderWind(speedMps);
    const alert = tier === 'pennant' || tier === 'danger' || tier === 'caution' ? ` is-${tier}` : '';
    setAttr(el.windBg, 'class', `wg-tile-cell-tint${alert}`);
    const color = speedKt === null || !Number.isFinite(speedKt) ? '' : `fill:${windBarbSpeedColor(speedKt)}`;
    setAttr(el.ring, 'style', color);
    setAttr(el.dial, 'style', color);
    const missing = tier === 'missing', arrow = !missing && tier !== 'calm' && directionDeg !== null;
    if (arrow) setAttr(el.arrow, 'transform', `translate(16.5 33) rotate(${fmt((directionDeg + 180) % 360)})`);
    setAttr(el.arrow, 'visibility', arrow ? 'visible' : 'hidden');
    setAttr(el.calm, 'visibility', arrow || missing ? 'hidden' : 'visible');
    setText(el.speed, missing ? '—' : `${Math.round(convertQuantity(speedMps, 'wind', units) ?? 0)} ${unitLabel('wind', units)}`);
    setAttr(el.speed, 'class', missing ? 'wg-tile-val is-muted' : 'wg-tile-val');
    setText(el.direction, missing || directionDeg === null ? '—' : compass16(directionDeg));
    setAttr(el.direction, 'class', `wg-tile-sub${alert}`);
    return `wg-tile-back${alert}`;
  }

  function paintClimb(reading: TileReading, useTol: boolean, inTower: boolean, units: DisplayUnits): void {
    const { estimatedClimbMps: here, peakClimbMps: peak, heightM, thermalTopM } = reading;
    let climb: number | null = null, caption = reading.noLift ? 'No thermal' : '—', tone = '';
    if (useTol) {
      const atBase = isAtCuBase(reading), capped = atBase || (thermalTopM !== null && heightM < thermalTopM - CAP_DROP_M);
      if (capped && here !== null && here >= MIN_CAPPED_CLIMB_MPS) [climb, caption] = [here, atBase ? '▲ Cu base' : '▲ At ceiling'];
      else if (peak !== null && peak > 0) [climb, caption] = [peak, '▲ Peak lift'];
    } else if (here !== null && here >= MIN_SHOWN_CLIMB_MPS) [climb, caption] = [here, '▲ Thermal'];
    else if (inTower) [climb, caption, tone] = [0, reading.overdeveloped ? '☁ In OD layer' : '☁ In Cu tower', ' is-cloud'];
    else if (here !== null) [climb, caption] = [0, 'Above lift'];
    // The bar keeps the dome's band colour; the number keeps the tile's ink.
    const band = climb !== null && climb >= MIN_SHOWN_CLIMB_MPS ? CLIMB_BANDS.find(({ maxMps }) => climb < maxMps) : undefined;
    const bar = climb !== null && climb > 0 ? clamp(climb / VARIO_FULL_MPS, 0.08, 1) * VARIO_MAX_PX : 0;
    setAttr(el.climbFill, 'y', String(fmt(42.5 - bar)));
    setAttr(el.climbFill, 'height', String(fmt(bar)));
    setAttr(el.climbFill, 'style', band ? `fill:${band.color}` : '');
    setText(el.climb, climb === null ? '—' : formatClimbRate(climb, units));
    setAttr(el.climb, 'class', band ? 'wg-tile-val' : 'wg-tile-val is-muted');
    setText(el.climbSub, caption);
    setAttr(el.climbSub, 'class', `wg-tile-sub${tone}`);
  }

  function paintSky(reading: TileReading, useTol: boolean, cu: Cumulus | null, inTower: boolean, units: DisplayUnits): void {
    const { heightM, cloudBaseM, cloudCoverPercent } = reading;
    const cover = cloudCoverPercent === null ? null : Math.round(clamp(cloudCoverPercent, 0, 100));
    const clear = cover !== null && cover <= CLEAR_SKY_MAX_PERCENT, lit = cloudOktasSegments(cover);
    setAttr(el.cloudBg, 'class', inTower ? 'wg-tile-cell-tint is-cloud' : 'wg-tile-cell-tint');
    el.oktas.forEach((okta, i) => setAttr(okta, 'class', i >= lit ? 'wg-tile-okta' : inTower ? 'wg-tile-okta is-cloud' : 'wg-tile-okta is-lit'));
    // Unknown cover leaves the cell empty.
    setText(el.sky, cover === null ? '' : inTower ? `${skyCoverageCode(cover)} ${reading.overdeveloped ? 'OD' : 'Cu'}` : clear ? 'CLR' : cu ? `${skyCoverageCode(cover)} ${cover}%` : `SKY ${cover}%`);
    setAttr(el.sky, 'class', inTower ? 'wg-tile-sky-code is-cloud' : clear ? 'wg-tile-sky-code is-muted' : 'wg-tile-sky-code');

    const line = (text: string, inCloud = false) => {
      setText(el.cloud, text);
      setAttr(el.cloud, 'class', inCloud ? 'wg-tile-sub is-cloud' : 'wg-tile-sub');
    };
    const topM = cloudTopM(reading);
    if (cu && cu.topM > cu.baseM && heightM >= cu.baseM && heightM <= cu.topM) {
      return line(`${reading.overdeveloped ? 'OD' : 'Cu'} ↕ ${formatQuantity(cu.topM - cu.baseM, 'elevation', 0, units).replace(/^0 /, '<1 ')}`, true);
    }
    if (useTol && isAtCuBase(reading)) return line('At Cu base', true);
    if (cloudBaseM !== null && heightM < cloudBaseM && cloudBaseM - heightM <= CLOUD_LOOKAHEAD_M) return line(`RH — · Base ${formatClearance(cloudBaseM - heightM, units, '+')}`);
    if (topM !== null && heightM > topM && heightM - topM <= CLOUD_LOOKBELOW_M) return line(`RH — · Top ${formatClearance(heightM - topM, units, '-')}`);
    line(cover === null ? 'Sky —' : clear ? `Sky ${cover}%` : `Local RH — · Sky ${cover}%`);
  }

  /** Returns whether the climb into the cloud is a hazard, and whether it rains. */
  function paintWeather(reading: TileReading, useTol: boolean, cu: Cumulus | null, inTower: boolean, units: DisplayUnits): { suck: boolean; rain: boolean } {
    const { heightM, precipMmHr: precip } = reading, known = precip !== null && Number.isFinite(precip);
    const rain = known && precip > SHEARED_LIFT.maximumRainMmPerHour;
    const inColumn = !useTol && cu !== null && heightM > cu.baseM + CU_BASE_INSET_M && heightM <= cu.topM + CU_TOP_TOLERANCE_M;
    const suck = (inTower || inColumn || (useTol && isAtCuBase(reading))) && cu !== null && cu.topM - cu.baseM >= WEATHER_DISPLAY.towerDepthM &&
      (reading.peakClimbMps ?? 0) >= WEATHER_DISPLAY.towerClimbMps;
    const rate = rain ? formatQuantity(precip, 'rainRate', undefined, units) : '';
    setAttr(el.rainBg, 'class', rain ? `wg-tile-cell-tint is-${suck ? 'danger' : 'rain'}` : 'wg-tile-cell-tint');
    const [text, tone] = suck ? [rain ? `${rate} · ⚠ Suck` : '⚠ Cloud suck', ' is-danger'] : rain ? [`Precip ${rate}`, ' is-rain']
      : reading.overdeveloped ? ['OD spreadout', ' is-caution'] : [known ? 'Dry' : 'Precip —', ''];
    setText(el.hazard, text);
    setAttr(el.hazard, 'class', `wg-tile-sub${tone}`);
    return { suck, rain };
  }

  return ({ aglText, mslText, useTol, time, reading, unitSystem }: TilePaint): { width: number; height: number } => {
    setText(el.agl, aglText);
    setText(el.msl, mslText);
    setText(el.badge, useTol ? '▲ TOL' : 'ALT');
    setAttr(el.badge, 'class', useTol ? 'wg-tile-badge' : 'wg-tile-badge is-free');
    setAttr(el.badgePill, 'class', useTol ? 'wg-tile-pill' : 'wg-tile-pill is-free');
    setText(el.time, time);
    const aglX = time ? Math.round(39 + time.length * 5.3 + 6) : 40;
    setAttr(el.agl, 'x', String(aglX));

    const topM = cloudTopM(reading);
    const cu = reading.cloudBaseM === null || topM === null || reading.cloudCoverPercent === null ? null : { baseM: reading.cloudBaseM, topM };
    const inTower = !useTol && cu !== null && cu.topM - cu.baseM >= MIN_TOWER_DEPTH_M && reading.heightM > cu.baseM + CU_BASE_INSET_M && reading.heightM <= cu.topM;
    const border = paintWind(reading, unitSystem);
    paintClimb(reading, useTol, inTower, unitSystem);
    paintSky(reading, useTol, cu, inTower, unitSystem);
    const { suck, rain } = paintWeather(reading, useTol, cu, inTower, unitSystem);
    setAttr(el.back, 'class', suck && !border.endsWith('is-pennant') ? 'wg-tile-back is-danger' : border);

    const hazardX = rain ? 118.5 : 109;
    setAttr(el.rainIcon, 'visibility', rain ? 'visible' : 'hidden');
    setAttr(el.hazard, 'x', String(hazardX));
    const headerWidth = time ? aglX + aglText.length * 6.4 + mslText.length * 5.4 + 18 : aglText.length * 6 + mslText.length * 5.2 + 52;
    const hazardWidth = hazardX + (el.hazard?.textContent ?? '').length * HAZARD_CHAR_PX + 8;
    const width = Math.max(WIDTH, Math.min(MAX_WIDTH, Math.ceil(Math.max(headerWidth, hazardWidth))));
    setAttr(el.msl, 'x', String(fmt(width - 5.5)));
    setAttr(el.divTop, 'x2', String(width));
    setAttr(el.divMid, 'x2', String(width));
    setAttr(el.rainBg, 'width', String(fmt(width - DIVIDER_X - 1.5)));
    setAttr(el.back, 'width', String(width));
    return { width, height: HEIGHT };
  };
}

interface Cumulus { readonly baseM: number; readonly topM: number }

/** The cumulus top, m MSL: the thermal top, at least the base. */
const cloudTopM = ({ cloudBaseM, thermalTopM }: TileReading) => cloudBaseM === null ? null : Math.max(cloudBaseM, thermalTopM ?? cloudBaseM);

/** True at the base of cumulus that caps the lift. */
const isAtCuBase = ({ cloudCapped, cloudBaseM, heightM }: TileReading) => cloudCapped && cloudBaseM !== null && Math.abs(heightM - cloudBaseM) <= CU_SNAP_TOLERANCE_M;

/** Sky cover of 0..100% as 0..5 lit segments. */
function cloudOktasSegments(percent: number | null): number {
  if (percent === null || !Number.isFinite(percent) || percent <= CLEAR_SKY_MAX_PERCENT) return 0;
  return clamp(Math.ceil(percent / 20), 1, 5);
}

/** The distance to a cloud, on round steps, with its `sign`. */
function formatClearance(metres: number, units: DisplayUnits, sign: '+' | '-'): string {
  const imperial = baseUnitSystem(units) === 'imperial', value = convertQuantity(Math.max(10, metres), 'elevation', units)!;
  if (imperial && value >= 10_000) return `${sign}${(value / 1000).toFixed(1)}k ft`;
  const step = imperial ? 50 : value >= 100 ? 10 : 5;
  return `${sign}${formatNumber(Math.round(value / step) * step)} ${unitLabel('elevation', units)}`;
}
