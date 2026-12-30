// Weather situations a pilot meets, each as a synthetic day at the fixture site. See sounding.ts for the column model.
// Magnitudes follow typical soundings for each regime; the gallery prints the computed peak values beside each chart.

import { baseUnitSystem, formatAltitude, formatNumber, type DisplayUnits } from '@av/client';
import { displayedWindSpeed, KNOTS_PER_MPS, METRES_PER_FOOT, windSpeedUnitLabel } from '@av/contracts/units';
import type { Scenario, Winds } from './sounding.ts';

const SPRING = '2027-04-24', SUMMER = '2027-07-15', AUTUMN = '2027-10-12', WINTER = '2027-01-20';
const STANDARD = [[10000, 6.5]] as const;
const LIGHT_WEST: Winds = [[0, 6, 280], [1500, 10, 290], [3000, 16, 290], [6000, 30, 280]];
/** 0 before `from`, 1 after `to`, linear between (local hours). */
const ramp = (h: number, from: number, to: number) => Math.min(1, Math.max(0, (h - from) / (to - from)));
const within = (x: number, lo: number, hi: number) => x >= lo && x <= hi;

const ktText = (kt: number, units: DisplayUnits) => `${displayedWindSpeed(kt / KNOTS_PER_MPS, units)} ${windSpeedUnitLabel(units)}`;
/** Rounds imperial altitudes (50 ft under 1,500 ft; 100 ft above) so synthetic parameters avoid false 1-foot precision. */
const altText = (m: number, units: DisplayUnits) => {
  if (baseUnitSystem(units) === 'imperial') {
    const ft = m / METRES_PER_FOOT;
    const step = ft < 1500 ? 50 : 100;
    return `${formatNumber(Math.round(ft / step) * step)} ft`;
  }
  return formatAltitude(m, units);
};
const tempText = (c: number, units: DisplayUnits) =>
  baseUnitSystem(units) === 'imperial' ? `${Math.round(c * 9 / 5 + 32)} °F` : `${c < 0 ? `−${Math.abs(c)}` : c} °C`;
const tempDeltaText = (deltaC: number, units: DisplayUnits) => {
  if (baseUnitSystem(units) === 'imperial') {
    const f = deltaC * 9 / 5;
    return `${formatNumber(f, Math.abs(f - Math.round(f)) < 0.05 ? 0 : 1)} °F`;
  }
  return `${formatNumber(deltaC, Math.abs(deltaC - Math.round(deltaC)) < 0.05 ? 0 : 1)} °C`;
};
const lapseText = (cPerKm: number, units: DisplayUnits) =>
  baseUnitSystem(units) === 'imperial'
    ? `${formatNumber(cPerKm * 9 / 5 * METRES_PER_FOOT, 1)} °F/1,000 ft`
    : `${formatNumber(cPerKm, Math.abs(cPerKm - Math.round(cPerKm)) < 0.05 ? 0 : 1)} °C/km`;

const HUMID_POPCORN: Scenario = {
  id: 'humid-popcorn', title: 'Humid summer cumulus',
  note: units => `Dewpoint ${tempText(22, units)}, ${lapseText(6, units)} lapse, light wind with isolated late-afternoon showers`,
  date: '2027-08-02', terrainM: 600, tMin: 21, tMax: 32, residualC: 26, dewC: 22, heatWm2: 300, lapse: [[10000, 6]],
  dry: [[10000, 8]], wind: [[0, 4, 200], [3000, 8, 230], [8000, 15, 250]], precip: h => within(h, 17, 18) ? 1 : 0,
};

export const SCENARIOS: readonly Scenario[] = [
  {
    id: 'spring-thermic', title: 'Spring thermal day',
    note: units => `Weak high pressure, ${lapseText(6.5, units)} lapse, ${tempDeltaText(15, units)} warmup, dewpoint ${tempText(5, units)}`,
    date: SPRING, terrainM: 600, tMin: 6, tMax: 21, residualC: 14, dewC: 5, heatWm2: 320, lapse: STANDARD,
    dry: [[3000, 12], [10000, 20]], wind: LIGHT_WEST,
  },
  {
    id: 'blue-day', title: 'Blue thermals',
    note: units => `Dry continental high, dewpoint ${tempText(-6, units)}; condensation level stays above thermal tops`,
    date: SPRING, terrainM: 600, tMin: 8, tMax: 26, residualC: 16, dewC: -6, heatWm2: 360, lapse: STANDARD,
    dry: [[10000, 22]], wind: [[0, 4, 200], [2000, 8, 240], [5000, 15, 260]],
  },
  {
    id: 'cumulus-streets', title: 'Post-frontal cumulus streets',
    note: units => `Post-frontal cold air, ${lapseText(7.5, units)} lapse, northwest flow ${ktText(12, units)} surface to ${ktText(24, units)} at ${altText(3000, units)} AGL`,
    date: '2027-04-10', terrainM: 600, tMin: 2, tMax: 14, residualC: 7, dewC: 0, heatWm2: 300, lapse: [[10000, 7.5]],
    dry: [[10000, 10]], wind: [[0, 12, 310], [1000, 18, 310], [3000, 24, 305], [6000, 35, 300]],
  },
  {
    id: 'inversion-cap', title: 'Subsidence inversion',
    note: units => `Summer ridge: ${tempDeltaText(3.6, units)} inversion between ${altText(800, units)} and ${altText(1100, units)} AGL, dry above`,
    date: SUMMER, terrainM: 600, tMin: 16, tMax: 28, residualC: 22, dewC: 14, heatWm2: 300,
    lapse: [[800, 7], [1100, -12], [10000, 6.5]], dry: [[10000, 25]], wind: [[0, 4, 180], [1000, 6, 220], [3000, 12, 260]],
  },
  {
    id: 'shear-no-lift', title: 'Strong wind and shear',
    note: units => `Tight pressure gradient: ${ktText(20, units)} surface, ${ktText(45, units)} at ${altText(2000, units)} AGL, ${ktText(60, units)} at ${altText(4000, units)} AGL`,
    date: SPRING, terrainM: 600, tMin: 8, tMax: 17, residualC: 12, dewC: 0, heatWm2: 220, lapse: STANDARD,
    dry: [[10000, 15]], wind: [[0, 20, 240], [500, 30, 245], [1000, 38, 250], [2000, 45, 255], [4000, 60, 260]],
  },
  {
    id: 'overdevelopment', title: 'Pulse thunderstorms',
    note: units => `Humid uncapped air, dewpoint ${tempText(20, units)}; afternoon storms to ${altText(10_000, units)} AGL with rain and anvil shade`,
    date: SUMMER, terrainM: 600, tMin: 19, tMax: 31, residualC: 25, dewC: 20, heatWm2: 340, lapse: [[10000, 6.8]],
    dry: [[10000, 8]], wind: [[0, 5, 220], [3000, 12, 240], [8000, 25, 250]],
    heat: h => 1 - 0.6 * ramp(h, 15, 17),
    moist: (h, z) => within(h, 14, 19) && within(z, 1400, 9000) ? 0.5 : undefined,
    ascent: (h, z) => within(z, 1500, 10000) ? 4 * ramp(h, 13, 15) * (1 - ramp(h, 18, 20)) * Math.sin(Math.PI * (z - 1500) / 8500) : 0,
    precip: h => within(h, 16, 18) ? 9 : 0,
  },
  {
    id: 'loaded-gun', title: 'Capped “loaded gun”',
    note: units => `Moist low air capped at ${altText(1200, units)}–${altText(1500, units)} AGL under a steep ${lapseText(8.5, units)} layer; late storm breaks the lid`,
    date: '2027-05-20', terrainM: 400, tMin: 21, tMax: 31, residualC: 25, dewC: 20, heatWm2: 300,
    lapse: [[1200, 6], [1500, -4], [5500, 8.5], [10000, 7]], dry: [[1600, 4], [10000, 18]],
    wind: [[0, 14, 170], [1000, 30, 190], [3000, 35, 230], [8000, 60, 250]],
    heat: h => 1 - 0.7 * ramp(h, 17, 18),
    advect: (h, z) => -6 * ramp(h, 18, 19) * Math.exp(-z / 500),
    dewShift: h => -3 * ramp(h, 18, 19),
    moist: (h, z) => within(h, 17, 20) && within(z, 1200, 10000) ? 0.5 : undefined,
    ascent: (h, z) => within(z, 1200, 10000) ? 4 * ramp(h, 16.5, 17.5) * (1 - ramp(h, 19, 20)) * Math.sin(Math.PI * (z - 1200) / 8800) : 0,
    precip: h => within(h, 18, 19) ? 25 : 0,
  },
  {
    id: 'inverted-v', title: 'High-based “inverted-V” convection',
    note: units => `High plateau: deep dry mixed layer under mid-level moisture near 500 hPa, dewpoint ${tempText(2, units)}`,
    date: '2027-07-10', terrainM: 1600, tMin: 14, tMax: 32, residualC: 24, dewC: 2, heatWm2: 420, lapse: [[4500, 8], [10000, 6.5]],
    dry: [[3500, 22], [5500, 3], [10000, 15]], wind: [[0, 8, 200], [3000, 15, 230], [7000, 30, 250]],
  },
  {
    id: 'sea-breeze', title: 'Sea breeze front',
    note: units => `Coastal plain: afternoon sea breeze turns southeast, cooling ${tempDeltaText(3, units)} while dewpoint rises ${tempDeltaText(4, units)}`,
    date: '2027-06-05', terrainM: 5, tMin: 14, tMax: 27, residualC: 20, dewC: 12, heatWm2: 330, lapse: STANDARD,
    dry: [[10000, 15]],
    wind: h => h < 13 ? [[0, 6, 300], [1000, 10, 280], [3000, 18, 270]]
      : h < 14 ? [[0, 10, 200], [500, 8, 230], [1000, 10, 270], [3000, 18, 270]]
      : [[0, 14, 150], [400, 10, 160], [800, 6, 230], [1500, 10, 280], [3000, 18, 270]],
    advect: (h, z) => -5 * ramp(h, 13, 15) * Math.exp(-z / 400),
    dewShift: h => 4 * ramp(h, 13, 15),
  },
  {
    id: 'mountain-wave', title: 'Mountain wave',
    note: units => `${ktText(30, units)}–${ktText(55, units)} cross-ridge wind over a stable ridge crest; standing wave to ${altText(7000, units)} AGL with lenticular near ${altText(3700, units)} AGL`,
    date: '2027-03-08', terrainM: 600, tMin: -2, tMax: 8, residualC: 4, dewC: -8, heatWm2: 150,
    lapse: [[1200, 6], [1800, -2], [10000, 6.5]], dry: [[10000, 14]],
    wind: [[0, 12, 300], [1000, 30, 300], [2000, 40, 295], [4000, 55, 290], [8000, 70, 285]],
    moist: (_, z) => within(z, 3500, 3900) ? 1.5 : undefined,
    ascent: (_, z) => within(z, 1200, 7000) ? 2.5 * Math.sin(Math.PI * (z - 1200) / 5800) : 0,
  },
  {
    id: 'ridge-wind', title: 'Stable northwest wind',
    note: units => `${ktText(18, units)}–${ktText(22, units)} northwest flow in stable autumn air (${lapseText(5, units)} lapse)`,
    date: AUTUMN, terrainM: 600, tMin: 6, tMax: 14, residualC: 11, dewC: -2, heatWm2: 180, lapse: [[10000, 5]],
    dry: [[10000, 14]], wind: [[0, 15, 310], [500, 20, 315], [2000, 24, 310], [5000, 35, 300]],
  },
  {
    id: 'stable-winter', title: 'Winter inversion',
    note: units => `Cold high pressure with a shallow surface inversion to ${altText(600, units)} AGL and weak winter sun`,
    date: WINTER, terrainM: 600, tMin: -8, tMax: 1, residualC: -3, dewC: -12, heatWm2: 80,
    lapse: [[600, -3], [10000, 6]], dry: [[10000, 10]], wind: [[0, 3, 30], [1000, 6, 300], [4000, 20, 290]],
  },
  {
    id: 'fog-burnoff', title: 'Valley fog',
    note: units => `Saturated valley fog to ${altText(350, units)} AGL until mid-morning; thermals build once fog clears`,
    date: AUTUMN, terrainM: 600, tMin: 7, tMax: 20, residualC: 13, dewC: 7, heatWm2: 280, lapse: STANDARD,
    dry: [[10000, 12]], wind: [[0, 2, 0], [1000, 6, 260], [3000, 14, 270]],
    heat: h => 0.25 + 0.75 * ramp(h, 9.5, 11),
    moist: (h, z) => h < 10 && z < 350 ? 0 : undefined,
  },
  {
    id: 'stratus-overcast', title: 'Stratocumulus overcast',
    note: units => `Saturated stratocumulus ${altText(900, units)}–${altText(1300, units)} AGL under an inversion with light drizzle`,
    date: '2027-11-05', terrainM: 600, tMin: 8, tMax: 11, residualC: 10, dewC: 7, heatWm2: 280,
    lapse: [[1200, 6], [1500, -6], [10000, 6.5]], dry: [[10000, 18]], wind: [[0, 8, 160], [1000, 15, 180], [3000, 20, 220]],
    heat: () => 0.2, moist: (_, z) => within(z, 900, 1300) ? 0.2 : undefined, precip: () => 0.2,
  },
  {
    id: 'high-desert', title: 'High desert',
    note: units => `High terrain (${altText(1500, units)} MSL), dry air (dewpoint ${tempText(-10, units)}), steep ${lapseText(8, units)} lapse`,
    date: '2027-06-20', terrainM: 1500, tMin: 12, tMax: 34, residualC: 26, dewC: -10, heatWm2: 450, lapse: [[10000, 8]],
    dry: [[10000, 25]], wind: [[0, 8, 220], [2000, 14, 230], [5000, 25, 240]],
  },
  HUMID_POPCORN,
  {
    ...HUMID_POPCORN, id: 'cu-under-deck', title: 'Cu under a deck',
    note: () => 'Humid afternoon cumulus capped below a separate mid-level cloud deck with a clear gap between',
    moist: (h, z) => within(h, 11, 18) && within(z, 1750, 2050) ? 0.5 : undefined,
  },
  {
    id: 'spread-out', title: 'Cumulus spreading out',
    note: units => `Inversion at ${altText(1700, units)}–${altText(2000, units)} AGL traps cumulus into an afternoon stratocumulus sheet`,
    date: '2027-05-15', terrainM: 600, tMin: 9, tMax: 21, residualC: 15, dewC: 9, heatWm2: 320,
    lapse: [[1700, 7], [2000, -3], [10000, 6.5]], dry: [[10000, 15]], wind: LIGHT_WEST,
    heat: h => 1 - 0.5 * ramp(h, 12, 14), moist: (h, z) => h >= 12 && within(z, 1500, 1900) ? 0.5 : undefined,
  },
  {
    id: 'cirrus-shield', title: 'Warm front approaching',
    note: units => `Cirrus above ${altText(7000, units)} AGL and afternoon altostratus from ${altText(4500, units)} AGL under a southerly veering southwest with height`,
    date: SPRING, terrainM: 600, tMin: 8, tMax: 18, residualC: 14, dewC: 3, heatWm2: 320, lapse: STANDARD,
    dry: [[10000, 16]], wind: [[0, 8, 160], [1500, 15, 190], [4000, 30, 220], [8000, 50, 240]],
    heat: h => 1 - 0.6 * ramp(h, 10, 16),
    moist: (h, z) => z >= 4500 && h >= 14 ? 0.5 : z >= 7000 ? 1 : undefined,
  },
  {
    id: 'cold-front', title: 'Cold front',
    note: units => `Southwest flow ahead of an afternoon frontal rain band, then northwest wind, ${tempDeltaText(6, units)} cooler and drier`,
    date: SPRING, terrainM: 600, tMin: 10, tMax: 22, residualC: 16, dewC: 10, heatWm2: 300, lapse: STANDARD,
    dry: [[10000, 12]],
    wind: h => h < 14 ? [[0, 12, 220], [1000, 25, 230], [3000, 35, 240]] : [[0, 16, 310], [1000, 25, 310], [3000, 35, 290]],
    heat: h => 1 - 0.6 * ramp(h, 12.5, 14) + 0.4 * ramp(h, 15, 16),
    advect: (h, z) => -6 * ramp(h, 14, 16) * Math.min(1, Math.max(0, 1 - (z - 1500) / 1500)),
    dewShift: h => -8 * ramp(h, 14, 16),
    moist: (h, z) => within(h, 13, 15) && z < 6000 ? 0.5 : undefined,
    ascent: (h, z) => within(h, 13, 15) && z < 6000 ? 1.5 * Math.sin(Math.PI * z / 6000) : 0,
    precip: h => within(h, 13, 15) ? 4 : 0,
  },
];

/** Single-owner unit-aware summary for each synthetic scenario (no knots, no statute-mile altitudes, no trailing periods). */
export function scenarioNote(scenario: Pick<Scenario, 'note'>, units: DisplayUnits): string {
  return scenario.note(units);
}
