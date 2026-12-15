// Hover-tile cell content for quadrants 1-3: wind, climb, and sky for one reading.

import { formatNumber } from '@av/client';
import type { WindgramReading } from './scene-types.ts';
import { CLEAR_SKY_MAX_PERCENT, skyCoverageCode } from './windgram-clouds.ts';
import {
  clamp,
  compass16,
  convertQuantity,
  fahrenheitToCelsius,
  formatClimbRate,
  knotsToMps,
  mpsToKnots,
  outlookClimbMps,
  outlookHeightM,
  outlookStepM,
  svgNumber as fmt,
  unitLabel,
  type UnitSystem,
} from './windgram-format.ts';
import { isAtCuBase, resolveSnappedTolClimb } from './windgram-readout.ts';
import { CLOUD_RH_THRESHOLD_PERCENT } from './windgram-sampling.ts';
import { setAttr, setText } from './windgram-svg-dom.ts';
import { CLIMB_BANDS, classifyParagliderWind, compassPoint, gustStandsOut, windBarbSpeedColor, WIND_SPEED_KNOT_THRESHOLDS, type ParagliderWindLevel } from '@av/contracts/units';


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
  readonly rainIcon: Element | null;
  readonly hazardEl: Element | null;
}

/** Quantizes 0..100% sky cover into 0..5 oktas-style indicator segments. */
export function cloudOktasSegments(cloudPercent: number | null): number {
  if (cloudPercent === null || !Number.isFinite(cloudPercent) || cloudPercent <= CLEAR_SKY_MAX_PERCENT) return 0;
  return clamp(Math.ceil(clamp(cloudPercent, 0, 100) / 20), 1, 5);
}

/** A clearance (`Base +`, `Top -`, by `sign`); on an outlook hour, one under a step reads `<250 m`, never `+0 m`. */
function formatClearance(metres: number, system: UnitSystem, outlook: boolean | undefined, sign: string): string {
  return outlook && !outlookHeightM(metres, system, true) ? `<${formatCompactSpan(outlookStepM(system), system, true)}` : sign + formatCompactSpan(metres, system, outlook, true);
}

/** On an outlook hour, spans sit on 250 m or 1,000 ft; a `clearance` rounds down, so it never grows. */
function formatCompactSpan(metres: number, system: UnitSystem, outlook = false, clearance = false): string {
  if (outlook) return `${formatNumber(convertQuantity(outlookHeightM(metres, system, clearance), 'elevation', system)!)} ${unitLabel('elevation', system)}`;
  const converted = convertQuantity(Math.max(10, metres), 'elevation', system) ?? metres;
  if (system === 'metric') {
    const rounded = converted >= 100 ? Math.round(converted / 10) * 10 : Math.max(10, Math.round(converted / 5) * 5);
    return `${formatNumber(rounded)} m`;
  }
  if (converted >= 10_000) {
    return `${(converted / 1000).toFixed(1)}k ft`;
  }
  const roundedFt = Math.max(50, Math.round(converted / 50) * 50);
  return `${formatNumber(roundedFt)} ft`;
}

/** Cloud, inversion, rain, and shear state at the inspected height. */
export function tileConditions(reading: WindgramReading, useTol: boolean) {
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
    activeLayer.depthM >= 50 &&
    reading.heightM > activeLayer.baseM + 20;
  const inAnyCloudAtHeight = inSaturatedCloud || inStratiformDeck || inConvectiveTower;
  const inInversion = reading.lapseCPer1000Ft != null && Number.isFinite(reading.lapseCPer1000Ft) && reading.lapseCPer1000Ft > 0.05;
  const precipMm = reading.precipitationMmHr;
  const hasRain = precipMm !== null && Number.isFinite(precipMm) && precipMm > 0.04;
  const shearedLift =
    reading.buoyancyShearRatio != null &&
    Number.isFinite(reading.buoyancyShearRatio) &&
    reading.buoyancyShearRatio <= 0.35;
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
    shearedLift,
  };
}

export type TileConditions = ReturnType<typeof tileConditions>;

/** Quadrant 1 also sets the tile border alert tier. */
export function paintWindCell(
  el: TileElements,
  reading: WindgramReading,
  unitSystem: UnitSystem,
): { readonly effectiveAlert: ParagliderWindLevel; readonly nearSurface: boolean } {
  const { back, windBg, dial, gustRing, windArrow, windCalm, windSpeed, windDir } = el;
  // Quadrant 1: wind dial (face = wind barb colour, ring = gust barb colour) + speed + compass direction + 10 m surface gust
  const speedMps = reading.speedKt === null ? null : knotsToMps(reading.speedKt);
  const pgWind = classifyParagliderWind(speedMps);
  const modelAglM = reading.modelTerrainM !== null && reading.heightM >= reading.modelTerrainM
    ? reading.heightM - reading.modelTerrainM
    : null;
  const nearSurface = reading.heightAglM !== null
    ? reading.heightAglM <= 150
    : (modelAglM !== null && modelAglM <= 150);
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
  const over = reading.outlook && gustKt !== null && (reading.speedKt === null || gustKt > reading.speedKt);
  const gustRounded = gustKt !== null ? Math.max(roundWind(knotsToMps(gustKt)), over && hasNearSurfaceGust ? roundWind(speedMps) + step : 0) : 0;
  const gustTag = hasNearSurfaceGust && (over || !reading.outlook)
    ? ` · G${gustRounded}`
    : (!nearSurface && hasSurfaceGustExcess && gustKt !== null && gustKt >= WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt)
      ? ` · Gnd G${gustRounded}`
      : '';
  const effectiveAlert: ParagliderWindLevel =
    hasNearSurfaceGust && gustKt !== null && gustKt >= WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt && (pgWind === 'calm' || pgWind === 'ok' || pgWind === 'moderate' || pgWind === 'caution')
      ? 'danger'
      : hasNearSurfaceGust && gustKt !== null && gustKt >= WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt && (pgWind === 'calm' || pgWind === 'ok' || pgWind === 'moderate')
        ? 'caution'
        : pgWind;
  const borderMod = effectiveAlert === 'pennant'
    ? ' is-pennant'
    : effectiveAlert === 'danger'
      ? ' is-danger'
      : effectiveAlert === 'caution'
        ? ' is-caution'
        : '';
  setAttr(back, 'class', `wg-tile-back${borderMod}`);
  setAttr(windBg, 'class', `wg-tile-cell-tint${borderMod}`);
  // The point card's dial in small: the wind's barb colour on the face, the 10 m gust's on the ring near the ground.
  // With no wind to set it against, or a gust under the hover height's wind, the ring keeps the face's colour.
  const faceColor = reading.speedKt === null || !Number.isFinite(reading.speedKt) ? null : windBarbSpeedColor(reading.speedKt);
  const ringColor = faceColor && hasNearSurfaceGust && gustKt !== null && gustKt >= reading.speedKt! ? windBarbSpeedColor(gustKt) : faceColor;
  setAttr(dial, 'style', faceColor ? `fill:${faceColor}` : '');
  setAttr(gustRing, 'style', ringColor ? `fill:${ringColor}` : '');

  if (pgWind === 'missing') {
    setAttr(windArrow, 'visibility', 'hidden');
    setAttr(windCalm, 'visibility', 'hidden');
    setText(windSpeed, '—');
    setAttr(windSpeed, 'class', 'wg-tile-val is-muted');
    setText(windDir, gustTag ? gustTag.slice(3) : '—');
    setAttr(windDir, 'class', 'wg-tile-sub');
  } else if (pgWind === 'calm') {
    setAttr(windArrow, 'visibility', 'hidden');
    setAttr(windCalm, 'visibility', 'visible');
    // Under the 5-unit step, as the clearances read `<250 m`; never `calm` beside a gust.
    setText(windSpeed, `${reading.outlook ? `<${step}` : roundWind(speedMps)} ${unitLabel('wind', unitSystem)}`);
    setAttr(windSpeed, 'class', 'wg-tile-val is-ok');
    setText(windDir, `${cardinal}${gustTag}`);
    setAttr(windDir, 'class', borderMod ? `wg-tile-sub${borderMod}` : 'wg-tile-sub');
  } else {
    if (dir !== null) {
      const downwindDeg = fmt((dir + 180) % 360);
      setAttr(windArrow, 'transform', `translate(16.5 33) rotate(${downwindDeg})`);
      setAttr(windArrow, 'visibility', 'visible');
      setAttr(windCalm, 'visibility', 'hidden');
    } else {
      setAttr(windArrow, 'visibility', 'hidden');
      setAttr(windCalm, 'visibility', 'visible');
    }
    setText(windSpeed, `${roundWind(speedMps)} ${unitLabel('wind', unitSystem)}`);
    setAttr(windSpeed, 'class', `wg-tile-val is-${pgWind}`);
    setText(windDir, `${cardinal}${gustTag}`);
    setAttr(windDir, 'class', borderMod ? `wg-tile-sub${borderMod}` : 'wg-tile-sub');
  }
  return { effectiveAlert, nearSurface };
}

/** Returns the climb rate shown in quadrant 2, or null when none applies. */
export function paintClimbCell(
  el: TileElements,
  reading: WindgramReading,
  conditions: TileConditions,
  useTol: boolean,
  unitSystem: UnitSystem,
): number | null {
  const { climbFill, climbVal, climbSub } = el;
  const { inInversion, shearedLift, hasRain, inConvectiveTower, activeLayer } = conditions;
  // Quadrant 2: Variometer Climb Rate & Neutral Model Vertical Motion
  // An outlook hour rounds the climb once, before it picks the caption, band and bar.
  const round = (mps: number | null) => mps !== null && reading.outlook ? outlookClimbMps(mps, unitSystem) : mps;
  const estimatedClimbMps = round(reading.estimatedClimbMps);
  let displayClimbMps: number | null = null;
  let climbCaption = inInversion && !useTol ? 'Inversion lid' : 'No thermal';
  let climbSubClass = 'wg-tile-sub';
  let waveMode: 'none' | 'up' | 'down' = 'none';
  if (useTol) {
    const snappedClimb = resolveSnappedTolClimb(reading);
    if (snappedClimb) {
      displayClimbMps = snappedClimb.climbMps;
      climbCaption = snappedClimb.tileCaption;
    }
  } else if (estimatedClimbMps !== null && estimatedClimbMps >= 0.05) {
    displayClimbMps = estimatedClimbMps;
    if (shearedLift) {
      climbCaption = '▲ Sheared lift';
      climbSubClass = 'wg-tile-sub is-caution';
    } else {
      climbCaption = '▲ Thermal';
    }
  } else if (!hasRain && reading.waveVelocityMps != null && reading.waveVelocityMps >= 0.5) {
    displayClimbMps = reading.waveVelocityMps;
    climbCaption = '△ Model ascent';
    climbSubClass = 'wg-tile-sub is-wave';
    waveMode = 'up';
  } else if (!hasRain && reading.waveVelocityMps != null && reading.waveVelocityMps <= -0.6) {
    displayClimbMps = reading.waveVelocityMps;
    climbCaption = '▽ Model descent';
    climbSubClass = 'wg-tile-sub is-caution';
    waveMode = 'down';
  } else if (inConvectiveTower) {
    displayClimbMps = 0;
    climbCaption = activeLayer?.kind === 'overdeveloped' ? '☁ In OD layer' : '☁ In Cu tower';
    climbSubClass = 'wg-tile-sub is-cloud';
  } else if (estimatedClimbMps !== null) {
    displayClimbMps = 0;
    // Only an outlook climb rounded to none gets here at 0.05 m/s or more: weak lift, not above it.
    climbCaption = inInversion ? 'Inversion lid' : reading.estimatedClimbMps! >= 0.05 ? 'Weak lift' : 'Above lift';
  }
  displayClimbMps = round(displayClimbMps);
  // Value and vario bar take the dome's climb band colour.
  const climbBand = displayClimbMps !== null && displayClimbMps >= 0.05 ? CLIMB_BANDS.find(band => displayClimbMps! < band.maxMps) ?? null : null;
  const climbStyle = waveMode === 'none' && climbBand ? `fill:${climbBand.color}` : '';
  const barFrac = displayClimbMps !== null && displayClimbMps > 0 ? clamp(displayClimbMps / 5.0, 0.08, 1) : 0;
  const barH = fmt(barFrac * TILE_VARIO_MAX_PX);
  setAttr(climbFill, 'y', String(fmt(42.5 - barFrac * TILE_VARIO_MAX_PX)));
  setAttr(climbFill, 'height', String(barH));
  setAttr(climbFill, 'class', waveMode === 'up' ? 'wg-tile-vario-fill is-wave' : 'wg-tile-vario-fill');
  setAttr(climbFill, 'style', climbStyle);
  setAttr(climbVal, 'style', climbStyle);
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
  return displayClimbMps;
}

export function paintSkyCell(
  el: TileElements,
  reading: WindgramReading,
  conditions: TileConditions,
  useTol: boolean,
  unitSystem: UnitSystem,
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
  const maxLayerCover = layers.length ? Math.max(...layers.map(l => l.coverPercent)) : null;
  const suppliedDisagreesWithLayer = cloudPct !== null && maxLayerCover !== null && maxLayerCover - cloudPct >= 25;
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
    skyCode = activeLayer ? `${activeLayer.coverageCode} ${activeLayer.coverPercent}%` : 'OVC';
    skyCodeClass = 'wg-tile-sky-code is-cloud';
  } else if (inConvectiveTower && activeLayer) {
    skyCode = `${activeLayer.coverageCode} ${activeLayer.kind === 'overdeveloped' ? 'OD' : 'Cu'}`;
    skyCodeClass = 'wg-tile-sky-code is-cloud';
  } else if (highOnly && cloudPct !== null) {
    skyCode = `HI ${cloudPct}%`;
    skyCodeClass = 'wg-tile-sky-code is-muted';
  } else if (layers.length >= 2) {
    skyCode = `${layers.length} LYR`;
  } else if (!localCloudKnown && cloudPct !== null) {
    skyCode = cloudPct <= CLEAR_SKY_MAX_PERCENT ? 'CLR' : `SKY ${cloudPct}%`;
    if (cloudPct <= CLEAR_SKY_MAX_PERCENT) skyCodeClass = 'wg-tile-sky-code is-muted';
  } else if (effectiveCoverPct !== null) {
    const code = skyCoverageCode(effectiveCoverPct);
    skyCode = code === 'CLR' ? 'CLR' : `${code} ${effectiveCoverPct}%`;
    if (code === 'CLR') skyCodeClass = 'wg-tile-sky-code is-muted';
  }
  setText(skyCodeEl, skyCode);
  setAttr(skyCodeEl, 'class', skyCodeClass);

  const cuLayer = layers.find(l => l.kind !== 'stratiform') ?? (activeLayer?.kind !== 'stratiform' ? activeLayer : null);
  const outsidePrefix = suppliedDisagreesWithLayer ? 'Moist RH' : 'Clear';
  if (moist) {
    const height = (m: number) => Math.round(convertQuantity(m, 'elevation', unitSystem)!);
    setText(cloudText, `${height(moist.baseM)}–${height(moist.topM)} ${unitLabel('elevation', unitSystem)} MSL`);
    setAttr(cloudText, 'class', 'wg-tile-sub');
  } else if (inSaturatedCloud) {
    const satDepth = activeLayer?.depthM ?? null;
    const cloudPrefix = !inLiquidSaturatedCloud && tempC !== null && tempC < 0
      ? '☁ Cold cloud'
      : suppliedDisagreesWithLayer
        ? '☁ Moist RH'
        : '☁ In cloud';
    const label = satDepth !== null && satDepth >= 40
      ? `${cloudPrefix} · ${formatCompactSpan(satDepth, unitSystem, reading.outlook)}`
      : cloudRhVal !== null
        ? `${cloudPrefix} · RH ${cloudRhVal}%`
        : cloudPrefix;
    setText(cloudText, label);
    setAttr(cloudText, 'class', 'wg-tile-sub is-cloud');
  } else if (inStratiformDeck && activeLayer) {
    const deckPrefix = suppliedDisagreesWithLayer ? '☁ Moist layer' : `☁ ${activeLayer.coverageCode} deck`;
    setText(cloudText, `${deckPrefix} · ${formatCompactSpan(activeLayer.depthM, unitSystem, reading.outlook)}`);
    setAttr(cloudText, 'class', 'wg-tile-sub is-cloud');
  } else if (inConvectiveTower && activeLayer) {
    const tag = activeLayer.kind === 'overdeveloped' ? 'OD' : 'Cu';
    setText(cloudText, `☁ In ${tag} · ${formatCompactSpan(activeLayer.depthM, unitSystem, reading.outlook)} deep`);
    setAttr(cloudText, 'class', 'wg-tile-sub is-cloud');
  } else if (useTol && isAtCuBase(reading)) {
    const label = cuLayer && cuLayer.depthM >= 50
      ? `Cu base · ${formatCompactSpan(cuLayer.depthM, unitSystem, reading.outlook)} deep`
      : liquidRhVal !== null
        ? `At Cu base · RH ${liquidRhVal}%`
        : 'At Cu base';
    setText(cloudText, label);
    setAttr(cloudText, 'class', 'wg-tile-sub is-cloud');
  } else if (reading.nearestCloudBaseAboveM != null && reading.nearestCloudBaseAboveM - reading.heightM <= 4000) {
    const clearanceM = reading.nearestCloudBaseAboveM - reading.heightM;
    setText(cloudText, `${outsidePrefix} · Base ${formatClearance(clearanceM, unitSystem, reading.outlook, '+')}`);
    setAttr(cloudText, 'class', 'wg-tile-sub');
  } else if (highOnly) {
    setText(cloudText, 'Clear · High cirrus');
    setAttr(cloudText, 'class', 'wg-tile-sub');
  } else if (reading.nearestCloudTopBelowM != null && reading.heightM - reading.nearestCloudTopBelowM <= 2500) {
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
  return { tempC, layers, cuLayer };
}
