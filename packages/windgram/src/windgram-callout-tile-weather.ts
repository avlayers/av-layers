// Hover-tile quadrant 4: temperature, dewpoint, and the single highest-priority hazard cue.

import { WEATHER_DISPLAY } from '@av/contracts/weather';
import { formatNumber, resolvedWindUnit } from '@av/client';
import { MPH_PER_MPS } from '@av/contracts/units';
import { shearedLift } from '@av/soaring';
import type { TileReading } from './scene-types.ts';
import type { paintSkyCell, paintWindCell, TileConditions, TileElements } from './windgram-callout-tile-cells.ts';
import { HIGH_INSTABILITY_CAPE_JKG } from './windgram-clouds.ts';
import { convertQuantity, formatQuantity, METRES_PER_THOUSAND_FEET, precipIntervalDetail, unitLabel, type DisplayUnits } from './windgram-format.ts';
import { isAtCuBase } from './windgram-readout.ts';
import { setAttr, setText } from './windgram-svg-dom.ts';

// Keep the cursor inside the tower while allowing for the sampled cloud top.
const CU_BASE_INSET_M = 20, CU_TOP_TOLERANCE_M = 10;
const DANGER_CAPE_JKG = 1800, COLD_OD_DEPTH_M = 1500;

export function paintWeatherCell(
  el: TileElements,
  reading: TileReading,
  conditions: TileConditions,
  useTol: boolean,
  unitSystem: DisplayUnits,
  prior: ReturnType<typeof paintSkyCell> & ReturnType<typeof paintWindCell> & { readonly hazardChars: number; readonly displayClimbMps: number | null; readonly thermalClimb: boolean },
): void {
  const { back, tempEl, dewpointEl, rainBg, hazardEl } = el;
  const { inLiquidSaturatedCloud, inConvectiveTower, hasRain, precipMm, inSaturatedCloud, inInversion } = conditions;
  const { tempC, count, cuLayer, effectiveAlert, nearSurface, displayClimbMps, thermalClimb } = prior;
  // Quadrant 4: Temperature + Dewpoint (Td) + Input-Supported Weather Cues
  if (tempC === null) {
    setText(tempEl, '—');
    setAttr(tempEl, 'class', 'wg-tile-val is-muted');
  } else {
    const dispTemp = Math.round(convertQuantity(tempC, 'temperature', unitSystem) ?? 0);
    const freezing = tempC <= 0;
    setText(tempEl, `${freezing ? '❄ ' : ''}${dispTemp}${unitLabel('temperature', unitSystem)}`);
    setAttr(tempEl, 'class', freezing ? 'wg-tile-val is-freeze' : 'wg-tile-val');
  }

  if (reading.dewPointC != null && Number.isFinite(reading.dewPointC)) {
    const dispTd = Math.round(convertQuantity(reading.dewPointC, 'temperature', unitSystem) ?? 0);
    setText(dewpointEl, `Td ${dispTd}°`);
  } else {
    setText(dewpointEl, '');
  }

  // Supercooled liquid icing requires liquid-water saturation (liquid RH >= 94%) in -20..0 °C
  const icingRisk = inLiquidSaturatedCloud && tempC !== null && tempC <= 0 && tempC >= WEATHER_DISPLAY.icingMinC;
  const cuDepthM = cuLayer?.depthM ?? 0;
  const inCuColumn =
    !useTol &&
    cuLayer !== null &&
    reading.heightM > cuLayer.baseM + CU_BASE_INSET_M &&
    reading.heightM <= cuLayer.topM + CU_TOP_TOLERANCE_M;
  const cloudSuckRisk =
    (inConvectiveTower || inCuColumn || (useTol && isAtCuBase(reading))) &&
    cuDepthM >= WEATHER_DISPLAY.towerDepthM &&
    (reading.peakClimbMps ?? 0) >= WEATHER_DISPLAY.towerClimbMps;
  const capeEff = (reading.capeJkg ?? 0) * (reading.capeFactor ?? 1);
  const highCape = capeEff >= HIGH_INSTABILITY_CAPE_JKG;
  const cape = highCape ? `CAPE ${formatNumber(Math.round(reading.capeJkg!))}` : '';
  const perKm = reading.windShear?.perKmMps;
  const shear = perKm !== undefined && perKm >= WEATHER_DISPLAY.shearMpsPerKm
    ? resolvedWindUnit(unitSystem) === 'mph'
      ? `Shear ${((perKm * MPH_PER_MPS * METRES_PER_THOUSAND_FEET) / 1000).toFixed(1)} mph/kft`
      : `Shear ${perKm.toFixed(1)} m/s per km`
    : '';
  if (effectiveAlert !== 'pennant' && cloudSuckRisk) {
    setAttr(back, 'class', 'wg-tile-back is-danger');
  }

  const hazard = (text: string, tier = '') => {
    setText(hazardEl, text);
    setAttr(hazardEl, 'class', tier ? `wg-tile-sub is-${tier}` : 'wg-tile-sub');
  };
  const danger = icingRisk || cloudSuckRisk || highCape;
  setAttr(rainBg, 'class', 'wg-tile-cell-tint' + (hasRain ? danger ? ' is-danger' : ' is-rain' : ''));
  if (hasRain && precipMm !== null) {
    const rate = formatQuantity(precipMm, 'rainRate', undefined, unitSystem);
    const interval = precipIntervalDetail(precipMm, reading.precipWindowH, reading.outlook, unitSystem);
    const span = interval && (reading.precipWindowH ?? 0) > 1 ? interval : null;
    const prefix = span ? `${rate} (${span.compactWindow})` : rate;
    const withRate = (label: string) => {
      const text = `${prefix} · ${label}`;
      return span && text.length > prior.hazardChars ? `${rate} (${span.hoursText}h) · ${label}` : text;
    };
    const warn = (label: string, brief?: string) => {
      const text = withRate(label);
      return hazard(brief && text.length > prior.hazardChars ? withRate(brief) : text, danger ? 'danger' : 'caution');
    };
    if (icingRisk) return cloudSuckRisk ? warn('❄ Ice · Suck', 'Ice+Suck') : warn('❄ Icing risk', 'Icing');
    if (cloudSuckRisk) return warn('⚠ Suck');
    if (highCape) return shear ? warn(`${cape} · Shr`, 'CAPE+Shr') : warn(cape, 'CAPE');
    if (shear) return warn(shear, 'Shear');
    if (reading.warmLayerAloft) return warn('Warm aloft');
    const rain = `Precip ${rate}` + (interval ? ` · ${interval.compactWindow} (${interval.totalText})` : '');
    return hazard(interval && rain.length > prior.hazardChars ? `${rate} · ${interval.totalText}/${interval.hoursText}h` : rain, 'rain');
  }

  if (icingRisk) return hazard(cloudSuckRisk ? '❄ Ice · ⚠ Suck' : '❄ Icing risk', 'danger');
  if (cloudSuckRisk) return hazard(highCape ? `⚠ Suck · ${cape}` : '⚠ Cloud suck', 'danger');
  if (nearSurface && reading.surfaceWindShift) return hazard('Wind shift', 'caution');
  if (highCape) return hazard(cape + (shear ? ' · Shear' : ''), shear || capeEff >= DANGER_CAPE_JKG ? 'danger' : 'caution');
  if (shear) return hazard(shear, 'caution');
  if (reading.overdeveloped) {
    const cold = cuLayer?.topTempC != null && cuLayer.topTempC <= WEATHER_DISPLAY.glaciatedTopC && cuDepthM >= COLD_OD_DEPTH_M;
    return hazard(cold ? 'OD · Cold top' : 'OD spreadout', 'caution');
  }
  if (thermalClimb && !inSaturatedCloud && shearedLift(displayClimbMps, reading.buoyancyShearRatio, precipMm)) {
    return hazard('Sheared', 'caution');
  }
  if (reading.warmLayerAloft) return hazard('Warm aloft');
  if (inInversion) return hazard('Inversion');
  const dry = Number.isFinite(precipMm);
  if (count >= 2) return hazard(dry ? `Dry · ${count} layers` : `${count} cloud layers`);
  hazard(dry ? 'Dry' : 'Precip —');
}
