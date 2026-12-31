// Hover-tile cell content for quadrants 1-3: wind, climb, and sky for one reading.

import { SHEARED_LIFT } from '@av/soaring/parameters';
import { baseUnitSystem, formatNumber } from '@av/client';
import { shearedLift } from '@av/soaring';
import type { TileReading } from './scene-types.ts';
import { SUBSIDENCE_MIN_MPS } from './windgram-atmosphere.ts';
import { CU_BASE_INSET_M, CLEAR_SKY_MAX_PERCENT, skyCoverageCode } from './windgram-clouds.ts';
import {
  clamp,
  compass16,
  convertQuantity,
  fahrenheitToCelsius,
  formatClimbRate,
  knotsToMps,
  mpsToKnots,
  outlookClimbMps,
  svgNumber as fmt,
  unitLabel,
  type DisplayUnits,
} from './windgram-format.ts';
import { cloudDepthText, outlookSpan, isAtCuBase, resolveSnappedTolClimb } from './windgram-readout.ts';
import { CLOUD_RH_THRESHOLD_PERCENT } from './windgram-sampling.ts';
import { setAttr, setText } from './windgram-svg-dom.ts';
import { CLIMB_BANDS, classifyParagliderWind, compassPoint, displayedGustSpeed, gustStandsOut, windBarbSpeedColor, WIND_SPEED_KNOT_THRESHOLDS, type ParagliderWindLevel } from '@av/contracts/units';


const SURFACE_GUST_MAX_AGL_M = 150, WAVE_READOUT_MPS = 0.5, CLOUD_LOOKAHEAD_M = 4000, CLOUD_LOOKBELOW_M = 2500;
const MIN_TOWER_DEPTH_M = 50, COVER_DISAGREEMENT_POINTS = 25;
const INVERSION_LAPSE_C_PER_KFT = 0.05;
/** Half of the smallest displayed tenth of a metre per second. */
const MIN_SHOWN_CLIMB_MPS = 0.05;

export const TILE_VARIO_MAX_PX = 18;

/** Live tile nodes; each is null when the mounted markup lacks it. */
export interface TileElements {
  readonly back: Element | null;
  readonly windBg: Element | null;
  readonly dial: Element | null;
  /** The ring round the dial: the gust's barb colour, or the wind's when no gust stands out. */
  readonly gustRing: Element | null;
  readonly windArrow: Element | null;
  readonly windCalm: Element | null;
  readonly windSpeed: Element | null;
  readonly windDir: Element | null;
  readonly climbFill: Element | null;
  readonly climbVal: Element | null;
  readonly climbSub: Element | null;
  readonly cloudBg: Element | null;
  readonly oktas: readonly (Element | null)[];
  readonly skyCodeEl: Element | null;
  readonly cloudText: Element | null;
  readonly rainBg: Element | null;
  readonly tempEl: Element | null;
  readonly dewpointEl: Element | null;
  readonly hazardEl: Element | null;
}

/** Quantizes 0..100% sky cover into 0..5 oktas-style indicator segments. */
export function cloudOktasSegments(cloudPercent: number | null): number {
  if (cloudPercent === null || !Number.isFinite(cloudPercent) || cloudPercent <= CLEAR_SKY_MAX_PERCENT) return 0;
  return clamp(Math.ceil(clamp(cloudPercent, 0, 100) / 20), 1, 5);
}

/** A clearance (`Base +`, `Top -`, by `sign`); on an outlook hour, one under a step reads `<250 m`, never `+0 m`. */
function formatClearance(metres: number, system: DisplayUnits, outlook: boolean | undefined, sign: string): string {
  if (outlook) return outlookSpan(metres, system, true, sign);
  const imperial = baseUnitSystem(system) === 'imperial';
  const value = convertQuantity(Math.max(10, metres), 'elevation', system)!;
  if (imperial && value >= 10_000) return `${sign}${(value / 1000).toFixed(1)}k ft`;
  const step = imperial ? 50 : value >= 100 ? 10 : 5;
  return `${sign}${formatNumber(Math.round(value / step) * step)} ${unitLabel('elevation', system)}`;
}

/** Cloud, inversion, rain, and shear state at the inspected height. */
export function tileConditions(reading: TileReading, useTol: boolean) {
  const rawLiquidRh = reading.relativeHumidityPercent !== null && Number.isFinite(reading.relativeHumidityPercent)
    ? clamp(reading.relativeHumidityPercent, 0, 100)
    : null;
  const liquidRhVal = rawLiquidRh !== null ? Math.round(rawLiquidRh) : null;
  const rawCloudRh = reading.cloudHumidityPercent ?? reading.relativeHumidityPercent;
  const clampedCloudRh = rawCloudRh !== null && Number.isFinite(rawCloudRh)
    ? clamp(rawCloudRh, 0, 100)
    : null;
  const cloudRhVal = clampedCloudRh !== null ? Math.round(clampedCloudRh) : null;
  const inLiquidSaturatedCloud = rawLiquidRh !== null && rawLiquidRh >= CLOUD_RH_THRESHOLD_PERCENT;
  const inSaturatedCloud = (reading.cloud === 'humidity' && !reading.moisture) ||
    (reading.activeCloudLayer != null && clampedCloudRh !== null && clampedCloudRh >= CLOUD_RH_THRESHOLD_PERCENT);
  const activeLayer = reading.activeCloudLayer ?? null;
  const inStratiformDeck = activeLayer?.kind === 'stratiform';
  const inConvectiveTower =
    !useTol &&
    activeLayer !== null &&
    activeLayer.kind !== 'stratiform' &&
    activeLayer.depthM >= MIN_TOWER_DEPTH_M &&
    reading.heightM > activeLayer.baseM + CU_BASE_INSET_M;
  const inAnyCloudAtHeight = inSaturatedCloud || inStratiformDeck || inConvectiveTower;
  const inInversion = reading.lapseCPer1000Ft != null && Number.isFinite(reading.lapseCPer1000Ft) && reading.lapseCPer1000Ft > INVERSION_LAPSE_C_PER_KFT;
  const precipMm = reading.precipitationMmHr;
  const hasRain = precipMm !== null && Number.isFinite(precipMm) && precipMm > SHEARED_LIFT.maximumRainMmPerHour;
  return {
    liquidRhVal,
    cloudRhVal,
    inLiquidSaturatedCloud,
    inSaturatedCloud,
    activeLayer,
    inStratiformDeck,
    inConvectiveTower,
    inAnyCloudAtHeight,
    inInversion,
    precipMm,
    hasRain,
  };
}

export type TileConditions = ReturnType<typeof tileConditions>;

/** Quadrant 1 also sets the tile border alert tier. */
export function paintWindCell(
  el: TileElements,
  reading: TileReading,
  unitSystem: DisplayUnits,
): { readonly effectiveAlert: ParagliderWindLevel; readonly nearSurface: boolean } {
  const { back, windBg, dial, gustRing, windArrow, windCalm, windSpeed, windDir } = el;
  // Quadrant 1: wind dial (face = wind barb colour, ring = gust barb colour) + speed + compass direction + 10 m surface gust
  const speedMps = reading.speedKt === null ? null : knotsToMps(reading.speedKt);
  const pgWind = classifyParagliderWind(speedMps);
  const modelAglM = reading.modelTerrainM === null ? NaN : reading.heightM - reading.modelTerrainM;
  const nearSurface = reading.heightAglM === null ? modelAglM >= 0 && modelAglM <= SURFACE_GUST_MAX_AGL_M : reading.heightAglM <= SURFACE_GUST_MAX_AGL_M;
  const surfaceWindKt = reading.surfaceWindSpeedMps !== null && Number.isFinite(reading.surfaceWindSpeedMps)
    ? mpsToKnots(reading.surfaceWindSpeedMps)
    : null;
  const hasSurfaceGustExcess = gustStandsOut(surfaceWindKt, reading.gustKt);
  const hasNearSurfaceGust = nearSurface && hasSurfaceGustExcess;
  const gustKt = reading.gustKt !== null && Number.isFinite(reading.gustKt) ? reading.gustKt : null;
  // An outlook hour shows wind and gusts on 5 km/h (mph) from one of 8 points.
  const step = reading.outlook ? 5 : 1, roundWind = (mps: number | null) => Math.round((convertQuantity(mps, 'wind', unitSystem) ?? 0) / step) * step;
  const dir = reading.directionDeg, cardinal = dir === null ? '—' : reading.outlook ? compassPoint(dir, 8) : compass16(dir);
  // On an outlook hour a gust over the hover height's wind reads at least one step over the rounded wind, never
  // `20 mph · G20`; near the ground one at or under that wind is left out.
  const showGust = nearSurface
    ? !reading.outlook || reading.speedKt === null || (gustKt !== null && gustKt > reading.speedKt)
    : gustKt !== null && gustKt >= WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt;
  let gustTag = '';
  if (hasSurfaceGustExcess && showGust && gustKt !== null) {
    const gust = reading.outlook
      ? Math.max(roundWind(knotsToMps(gustKt)), nearSurface ? roundWind(speedMps) + step : 0)
      : displayedGustSpeed(knotsToMps(gustKt), unitSystem);
    if (gust !== null) gustTag = nearSurface ? ` · G${gust}` : ` · Gnd G${gust}`;
  }
  const missing = pgWind === 'missing', calm = pgWind === 'calm';
  let effectiveAlert = pgWind;
  if (hasNearSurfaceGust && gustKt !== null && !missing && pgWind !== 'pennant' && pgWind !== 'danger') {
    if (gustKt >= WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt) effectiveAlert = 'danger';
    else if (gustKt >= WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt) effectiveAlert = 'caution';
  }
  const borderMod = effectiveAlert === 'pennant' || effectiveAlert === 'danger' || effectiveAlert === 'caution'
    ? ` is-${effectiveAlert}` : '';
  setAttr(back, 'class', `wg-tile-back${borderMod}`);
  setAttr(windBg, 'class', `wg-tile-cell-tint${borderMod}`);
  // The point card's dial in small: the wind's barb colour on the face, the 10 m gust's on the ring near the ground.
  // With no wind to set it against, or a gust under the hover height's wind, the ring keeps the face's colour.
  const faceColor = reading.speedKt === null || !Number.isFinite(reading.speedKt) ? null : windBarbSpeedColor(reading.speedKt);
  const ringColor = faceColor && hasNearSurfaceGust && gustKt !== null && gustKt >= reading.speedKt! ? windBarbSpeedColor(gustKt) : faceColor;
  setAttr(dial, 'style', faceColor ? `fill:${faceColor}` : '');
  setAttr(gustRing, 'style', ringColor ? `fill:${ringColor}` : '');

  const arrow = !missing && !calm && dir !== null;
  if (arrow) setAttr(windArrow, 'transform', `translate(16.5 33) rotate(${fmt((dir + 180) % 360)})`);
  setAttr(windArrow, 'visibility', arrow ? 'visible' : 'hidden');
  setAttr(windCalm, 'visibility', arrow || missing ? 'hidden' : 'visible');
  const speed = calm && reading.outlook ? `<${step}` : roundWind(speedMps);
  setText(windSpeed, missing ? '—' : `${speed} ${unitLabel('wind', unitSystem)}`);
  setAttr(windSpeed, 'class', missing ? 'wg-tile-val is-muted' : 'wg-tile-val');
  setText(windDir, missing ? gustTag.slice(3) || '—' : cardinal + gustTag);
  setAttr(windDir, 'class', `wg-tile-sub${borderMod}`);
  return { effectiveAlert, nearSurface };
}

/** Returns the climb rate shown in quadrant 2 and whether it represents convective thermal lift. */
export function paintClimbCell(
  el: TileElements,
  reading: TileReading,
  conditions: TileConditions,
  useTol: boolean,
  unitSystem: DisplayUnits,
): { readonly displayClimbMps: number | null; readonly thermalClimb: boolean } {
  const { climbFill, climbVal, climbSub } = el;
  const { inInversion, hasRain, precipMm, inConvectiveTower, activeLayer } = conditions;
  // Quadrant 2: Variometer Climb Rate & Neutral Model Vertical Motion
  // An outlook hour rounds the climb once, before it picks the caption, band and bar.
  const round = (mps: number | null) => mps !== null && reading.outlook ? outlookClimbMps(mps, unitSystem) : mps;
  const estimatedClimbMps = round(reading.estimatedClimbMps);
  let displayClimbMps: number | null = null;
  let climbCaption = inInversion && !useTol ? 'Inversion lid' : 'No thermal';
  let climbSubClass = 'wg-tile-sub';
  let waveMode: 'none' | 'up' | 'down' = 'none';
  let thermalClimb = false;
  if (useTol) {
    const snappedClimb = resolveSnappedTolClimb(reading);
    if (snappedClimb) {
      displayClimbMps = snappedClimb.climbMps;
      climbCaption = snappedClimb.tileCaption;
      thermalClimb = true;
    }
  } else if (estimatedClimbMps !== null && estimatedClimbMps >= MIN_SHOWN_CLIMB_MPS) {
    displayClimbMps = estimatedClimbMps;
    thermalClimb = true;
    if (shearedLift(estimatedClimbMps, reading.buoyancyShearRatio, precipMm)) {
      climbCaption = '▲ Sheared lift';
      climbSubClass = 'wg-tile-sub is-caution';
    } else {
      climbCaption = '▲ Thermal';
    }
  } else if (!hasRain && reading.waveVelocityMps != null && reading.waveVelocityMps >= WAVE_READOUT_MPS) {
    displayClimbMps = reading.waveVelocityMps;
    climbCaption = '△ Model ascent';
    climbSubClass = 'wg-tile-sub is-wave';
    waveMode = 'up';
  } else if (!hasRain && reading.waveVelocityMps != null && reading.waveVelocityMps <= -SUBSIDENCE_MIN_MPS) {
    displayClimbMps = reading.waveVelocityMps;
    climbCaption = '▽ Subsidence';
    climbSubClass = 'wg-tile-sub is-caution';
    waveMode = 'down';
  } else if (inConvectiveTower) {
    displayClimbMps = 0;
    climbCaption = activeLayer?.kind === 'overdeveloped' ? '☁ In OD layer' : '☁ In Cu tower';
    climbSubClass = 'wg-tile-sub is-cloud';
  } else if (estimatedClimbMps !== null) {
    displayClimbMps = 0;
    // Only an outlook climb rounded to none gets here at 0.05 m/s or more: weak lift, not above it.
    climbCaption = inInversion ? 'Inversion lid' : reading.estimatedClimbMps! >= MIN_SHOWN_CLIMB_MPS ? 'Weak lift' : 'Above lift';
  }
  displayClimbMps = round(displayClimbMps);
  // Keep the dome's band colour on the bar and the number in the tile's ink.
  const climbBand = displayClimbMps !== null && displayClimbMps >= MIN_SHOWN_CLIMB_MPS ? CLIMB_BANDS.find(band => displayClimbMps! < band.maxMps) ?? null : null;
  const climbStyle = waveMode === 'none' && climbBand ? `fill:${climbBand.color}` : '';
  const barFrac = displayClimbMps !== null && displayClimbMps > 0 ? clamp(displayClimbMps / 5.0, 0.08, 1) : 0;
  const barH = fmt(barFrac * TILE_VARIO_MAX_PX);
  setAttr(climbFill, 'y', String(fmt(42.5 - barFrac * TILE_VARIO_MAX_PX)));
  setAttr(climbFill, 'height', String(barH));
  setAttr(climbFill, 'class', waveMode === 'up' ? 'wg-tile-vario-fill is-wave' : 'wg-tile-vario-fill');
  setAttr(climbFill, 'style', climbStyle);
  if (displayClimbMps === null) {
    setText(climbVal, '—');
    setAttr(climbVal, 'class', 'wg-tile-val is-muted');
  } else {
    setText(climbVal, reading.outlook && !displayClimbMps ? `~0 ${unitLabel('lift', unitSystem)}` : formatClimbRate(displayClimbMps, unitSystem));
    const valClass = waveMode === 'up'
      ? 'wg-tile-val is-wave'
      : waveMode === 'down'
        ? 'wg-tile-val is-sink'
        : climbBand
          ? 'wg-tile-val'
          : 'wg-tile-val is-muted';
    setAttr(climbVal, 'class', valClass);
  }
  setText(climbSub, climbCaption);
  setAttr(climbSub, 'class', climbSubClass);
  return { displayClimbMps, thermalClimb };
}

export function paintSkyCell(
  el: TileElements,
  reading: TileReading,
  conditions: TileConditions,
  useTol: boolean,
  unitSystem: DisplayUnits,
) {
  const { cloudBg, oktas, skyCodeEl, cloudText } = el;
  const {
    liquidRhVal,
    cloudRhVal,
    inLiquidSaturatedCloud,
    inSaturatedCloud,
    activeLayer,
    inStratiformDeck,
    inConvectiveTower,
    inAnyCloudAtHeight,
  } = conditions;
  // Quadrant 3: 5-Segment Sky Oktas + Aviation Sky Cover + Inferred Cloud State
  const tempC = reading.temperatureF == null ? null : fahrenheitToCelsius(reading.temperatureF);
  const cloudPct = reading.cloudCoverTotalPercent === null
    ? null
    : Math.round(clamp(reading.cloudCoverTotalPercent, 0, 100));
  const layers = reading.cloudLayers ?? [];
  const count = reading.cloudSpanCount ?? 0;
  const maxLayerCover = layers.length ? Math.max(...layers.map(l => l.coverPercent)) : null;
  const suppliedDisagreesWithLayer = cloudPct !== null && maxLayerCover !== null && maxLayerCover - cloudPct >= COVER_DISAGREEMENT_POINTS;
  const effectiveCoverPct = cloudPct !== null && maxLayerCover !== null
    ? (suppliedDisagreesWithLayer ? cloudPct : Math.max(cloudPct, maxLayerCover))
    : (cloudPct ?? maxLayerCover ?? (inSaturatedCloud ? 100 : null));
  const localRhKnown = liquidRhVal !== null || cloudRhVal !== null;
  const localCloudKnown = localRhKnown || layers.length > 0;
  const highOnly = Boolean(reading.highCloudOnly) && !inAnyCloudAtHeight && localRhKnown;
  const moist = !activeLayer && reading.moisture;
  const litCount = moist ? 0 : cloudOktasSegments(activeLayer?.coverPercent ?? effectiveCoverPct);

  setAttr(cloudBg, 'class', inAnyCloudAtHeight ? 'wg-tile-cell-tint is-cloud' : 'wg-tile-cell-tint');
  for (let i = 0; i < oktas.length; i++) {
    const lit = i < litCount;
    const oktaCls = !lit
      ? 'wg-tile-okta'
      : inAnyCloudAtHeight
        ? 'wg-tile-okta is-cloud'
        : highOnly
          ? 'wg-tile-okta is-high'
          : 'wg-tile-okta is-lit';
    setAttr(oktas[i], 'class', oktaCls);
  }

  // Unknown cover leaves the cell empty, as the temperature cell does.
  let skyCode = '';
  let skyCodeClass = 'wg-tile-sky-code';
  if (moist) {
    skyCode = cloudRhVal === null ? 'RH —' : `RH ${cloudRhVal}%`;
  } else if (inStratiformDeck && activeLayer) {
    skyCode = `${activeLayer.coverageCode} ${Math.round(activeLayer.coverPercent)}%`;
    skyCodeClass = 'wg-tile-sky-code is-cloud';
  } else if (suppliedDisagreesWithLayer) {
    skyCode = `SKY ${cloudPct}%`;
    if (inAnyCloudAtHeight) skyCodeClass = 'wg-tile-sky-code is-cloud';
    else if (cloudPct <= CLEAR_SKY_MAX_PERCENT) skyCodeClass = 'wg-tile-sky-code is-muted';
  } else if (inSaturatedCloud) {
    skyCode = activeLayer ? `${activeLayer.coverageCode} ${Math.round(activeLayer.coverPercent)}%` : 'OVC';
    skyCodeClass = 'wg-tile-sky-code is-cloud';
  } else if (inConvectiveTower && activeLayer) {
    skyCode = `${activeLayer.coverageCode} ${activeLayer.kind === 'overdeveloped' ? 'OD' : 'Cu'}`;
    skyCodeClass = 'wg-tile-sky-code is-cloud';
  } else if (highOnly && cloudPct !== null) {
    skyCode = `HI ${cloudPct}%`;
    skyCodeClass = 'wg-tile-sky-code is-muted';
  } else if (count >= 2) {
    skyCode = `${count} LYR`;
  } else if (!localCloudKnown && cloudPct !== null) {
    skyCode = cloudPct <= CLEAR_SKY_MAX_PERCENT ? 'CLR' : `SKY ${cloudPct}%`;
    if (cloudPct <= CLEAR_SKY_MAX_PERCENT) skyCodeClass = 'wg-tile-sky-code is-muted';
  } else if (effectiveCoverPct !== null) {
    const code = skyCoverageCode(effectiveCoverPct);
    skyCode = code === 'CLR' ? 'CLR' : `${code} ${Math.round(effectiveCoverPct)}%`;
    if (code === 'CLR') skyCodeClass = 'wg-tile-sky-code is-muted';
  }
  setText(skyCodeEl, skyCode);
  setAttr(skyCodeEl, 'class', skyCodeClass);

  const cuLayer = layers.find(l => l.kind !== 'stratiform') ?? (activeLayer?.kind !== 'stratiform' ? activeLayer : null);
  const outsidePrefix = !localRhKnown ? 'RH —' : suppliedDisagreesWithLayer ? 'Moist RH' : 'Clear';
  const depth = cloudDepthText(reading, unitSystem);
  const cold = inSaturatedCloud && !inLiquidSaturatedCloud && tempC !== null && tempC < 0;
  if (moist) {
    const height = (m: number) => Math.round(convertQuantity(m, 'elevation', unitSystem)!);
    setText(cloudText, `${height(moist.baseM)}–${height(moist.topM)} ${unitLabel('elevation', unitSystem)} MSL`);
    setAttr(cloudText, 'class', 'wg-tile-sub');
  } else if (depth) {
    const tag = !activeLayer ? 'Gap' : activeLayer.kind === 'cumulus' ? 'Cu'
      : activeLayer.kind === 'overdeveloped' ? 'OD' : cold ? '☁ Cold cloud' : 'Deck';
    setText(cloudText, `${tag} ↕ ${depth}`);
    setAttr(cloudText, 'class', activeLayer ? 'wg-tile-sub is-cloud' : 'wg-tile-sub');
  } else if (inSaturatedCloud) {
    const prefix = cold ? '☁ Cold cloud' : suppliedDisagreesWithLayer ? '☁ Moist RH' : '☁ In cloud';
    setText(cloudText, cloudRhVal === null ? prefix : `${prefix} · RH ${cloudRhVal}%`);
    setAttr(cloudText, 'class', 'wg-tile-sub is-cloud');
  } else if (useTol && isAtCuBase(reading)) {
    setText(cloudText, liquidRhVal !== null ? `At Cu base · RH ${liquidRhVal}%` : 'At Cu base');
    setAttr(cloudText, 'class', 'wg-tile-sub is-cloud');
  } else if (reading.nearestCloudBaseAboveM != null && reading.nearestCloudBaseAboveM - reading.heightM <= CLOUD_LOOKAHEAD_M) {
    const clearanceM = reading.nearestCloudBaseAboveM - reading.heightM;
    setText(cloudText, `${outsidePrefix} · Base ${formatClearance(clearanceM, unitSystem, reading.outlook, '+')}`);
    setAttr(cloudText, 'class', 'wg-tile-sub');
  } else if (highOnly) {
    setText(cloudText, 'Clear · High cirrus');
    setAttr(cloudText, 'class', 'wg-tile-sub');
  } else if (reading.nearestCloudTopBelowM != null && reading.heightM - reading.nearestCloudTopBelowM <= CLOUD_LOOKBELOW_M) {
    const aboveM = reading.heightM - reading.nearestCloudTopBelowM;
    setText(cloudText, `${outsidePrefix} · Top ${formatClearance(aboveM, unitSystem, reading.outlook, '-')}`);
    setAttr(cloudText, 'class', 'wg-tile-sub');
  } else if (liquidRhVal !== null) {
    setText(cloudText, `${outsidePrefix} · RH ${liquidRhVal}%`);
    setAttr(cloudText, 'class', 'wg-tile-sub');
  } else if (cloudRhVal !== null) {
    setText(cloudText, `Model RH ${cloudRhVal}%`);
    setAttr(cloudText, 'class', 'wg-tile-sub');
  } else if (cloudPct !== null) {
    setText(cloudText, cloudPct <= CLEAR_SKY_MAX_PERCENT ? `Sky ${cloudPct}%` : `Local RH — · Sky ${cloudPct}%`);
    setAttr(cloudText, 'class', 'wg-tile-sub');
  } else {
    setText(cloudText, 'Sky —');
    setAttr(cloudText, 'class', 'wg-tile-sub');
  }
  return { tempC, count, cuLayer };
}
