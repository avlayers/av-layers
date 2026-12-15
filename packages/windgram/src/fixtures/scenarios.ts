// Weather situations a pilot meets, each as a synthetic day at the fixture site. See sounding.ts for the column model.
// Magnitudes follow typical soundings for each regime; the gallery prints the computed peak values beside each chart.

import type { Scenario, Winds } from './sounding.ts';

const SPRING = '2027-04-24', SUMMER = '2027-07-15', AUTUMN = '2027-10-12', WINTER = '2027-01-20';
const STANDARD = [[10000, 6.5]] as const;
const LIGHT_WEST: Winds = [[0, 6, 280], [1500, 10, 290], [3000, 16, 290], [6000, 30, 280]];
/** 0 before `from`, 1 after `to`, linear between (local hours). */
const ramp = (h: number, from: number, to: number) => Math.min(1, Math.max(0, (h - from) / (to - from)));
const within = (x: number, lo: number, hi: number) => x >= lo && x <= hi;

const HUMID_POPCORN: Scenario = {
  id: 'humid-popcorn', title: 'Humid summer cumulus',
  note: 'Dewpoint 22 °C, 6 °C/km, light wind. Isolated showers 17–18 h.',
  date: '2027-08-02', terrainM: 600, tMin: 21, tMax: 32, residualC: 26, dewC: 22, heatWm2: 300, lapse: [[10000, 6]],
  dry: [[10000, 8]], wind: [[0, 4, 200], [3000, 8, 230], [8000, 15, 250]], precip: h => within(h, 17, 18) ? 1 : 0,
};

export const SCENARIOS: readonly Scenario[] = [
  {
    id: 'spring-thermic', title: 'Spring thermal day',
    note: 'Weak high pressure, 6.5 °C/km, 15 °C diurnal range, dewpoint 5 °C.',
    date: SPRING, terrainM: 600, tMin: 6, tMax: 21, residualC: 14, dewC: 5, heatWm2: 320, lapse: STANDARD,
    dry: [[3000, 12], [10000, 20]], wind: LIGHT_WEST,
  },
  {
    id: 'blue-day', title: 'Blue thermals',
    note: 'Dry continental high, dewpoint −6 °C. Condensation level stays above the thermal tops.',
    date: SPRING, terrainM: 600, tMin: 8, tMax: 26, residualC: 16, dewC: -6, heatWm2: 360, lapse: STANDARD,
    dry: [[10000, 22]], wind: [[0, 4, 200], [2000, 8, 240], [5000, 15, 260]],
  },
  {
    id: 'cumulus-streets', title: 'Post-frontal cumulus streets',
    note: 'Cold advection behind a front, 7.5 °C/km, northwest flow 12 kt at 10 m and 24 kt at 3 km.',
    date: '2027-04-10', terrainM: 600, tMin: 2, tMax: 14, residualC: 7, dewC: 0, heatWm2: 300, lapse: [[10000, 7.5]],
    dry: [[10000, 10]], wind: [[0, 12, 310], [1000, 18, 310], [3000, 24, 305], [6000, 35, 300]],
  },
  {
    id: 'inversion-cap', title: 'Subsidence inversion',
    note: 'Summer ridge: 3.6 °C warming between 800 and 1,100 m AGL, very dry above, humid below.',
    date: SUMMER, terrainM: 600, tMin: 16, tMax: 28, residualC: 22, dewC: 14, heatWm2: 300,
    lapse: [[800, 7], [1100, -12], [10000, 6.5]], dry: [[10000, 25]], wind: [[0, 4, 180], [1000, 6, 220], [3000, 12, 260]],
  },
  {
    id: 'shear-no-lift', title: 'Strong wind and shear',
    note: 'Tight gradient: 20 kt at 10 m, 45 kt at 2 km, 60 kt at 4 km.',
    date: SPRING, terrainM: 600, tMin: 8, tMax: 17, residualC: 12, dewC: 0, heatWm2: 220, lapse: STANDARD,
    dry: [[10000, 15]], wind: [[0, 20, 240], [500, 30, 245], [1000, 38, 250], [2000, 45, 255], [4000, 60, 260]],
  },
  {
    id: 'overdevelopment', title: 'Pulse thunderstorms',
    note: 'Humid, uncapped summer air, dewpoint 20 °C. Storms 14–19 h with ascent to 10 km, rain 16–18 h and anvil shade.',
    date: SUMMER, terrainM: 600, tMin: 19, tMax: 31, residualC: 25, dewC: 20, heatWm2: 340, lapse: [[10000, 6.8]],
    dry: [[10000, 8]], wind: [[0, 5, 220], [3000, 12, 240], [8000, 25, 250]],
    heat: h => 1 - 0.6 * ramp(h, 15, 17),
    moist: (h, z) => within(h, 14, 19) && within(z, 1400, 9000) ? 0.5 : undefined,
    ascent: (h, z) => within(z, 1500, 10000) ? 4 * ramp(h, 13, 15) * (1 - ramp(h, 18, 20)) * Math.sin(Math.PI * (z - 1500) / 8500) : 0,
    precip: h => within(h, 16, 18) ? 9 : 0,
  },
  {
    id: 'loaded-gun', title: 'Capped “loaded gun”',
    note: 'Miller Type I: moist layer under an elevated mixed layer (8.5 °C/km) with a 1.2–1.5 km AGL lid. A storm breaks the cap at 17 h: rain 18–19 h, anvil shade and outflow.',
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
    note: 'High plateau: deep dry-adiabatic mixed layer under a moist layer near 500 hPa, dewpoint 2 °C.',
    date: '2027-07-10', terrainM: 1600, tMin: 14, tMax: 32, residualC: 24, dewC: 2, heatWm2: 420, lapse: [[4500, 8], [10000, 6.5]],
    dry: [[3500, 22], [5500, 3], [10000, 15]], wind: [[0, 8, 200], [3000, 15, 230], [7000, 30, 250]],
  },
  {
    id: 'sea-breeze', title: 'Sea breeze front',
    note: 'Coastal plain. Marine air arrives 13–15 h: 10 m wind backs to 150°, surface cools about 3 °C and dewpoint rises 4 °C.',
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
    note: '30–55 kt cross-ridge flow over a stable layer at ridge top (1.2–1.8 km AGL). Standing ascent from ridge top to 7 km, lenticular near 3.7 km.',
    date: '2027-03-08', terrainM: 600, tMin: -2, tMax: 8, residualC: 4, dewC: -8, heatWm2: 150,
    lapse: [[1200, 6], [1800, -2], [10000, 6.5]], dry: [[10000, 14]],
    wind: [[0, 12, 300], [1000, 30, 300], [2000, 40, 295], [4000, 55, 290], [8000, 70, 285]],
    moist: (_, z) => within(z, 3500, 3900) ? 1.5 : undefined,
    ascent: (_, z) => within(z, 1200, 7000) ? 2.5 * Math.sin(Math.PI * (z - 1200) / 5800) : 0,
  },
  {
    id: 'ridge-wind', title: 'Stable northwest wind',
    note: '18–22 kt northwest flow in stable autumn air, 5 °C/km.',
    date: AUTUMN, terrainM: 600, tMin: 6, tMax: 14, residualC: 11, dewC: -2, heatWm2: 180, lapse: [[10000, 5]],
    dry: [[10000, 14]], wind: [[0, 15, 310], [500, 20, 315], [2000, 24, 310], [5000, 35, 300]],
  },
  {
    id: 'stable-winter', title: 'Winter inversion',
    note: 'Cold high, inversion from the surface to 600 m AGL, peak sensible heat 80 W/m².',
    date: WINTER, terrainM: 600, tMin: -8, tMax: 1, residualC: -3, dewC: -12, heatWm2: 80,
    lapse: [[600, -3], [10000, 6]], dry: [[10000, 10]], wind: [[0, 3, 30], [1000, 6, 300], [4000, 20, 290]],
  },
  {
    id: 'fog-burnoff', title: 'Valley fog',
    note: 'Saturated surface layer to 350 m AGL until 10 h; heating starts at a quarter strength.',
    date: AUTUMN, terrainM: 600, tMin: 7, tMax: 20, residualC: 13, dewC: 7, heatWm2: 280, lapse: STANDARD,
    dry: [[10000, 12]], wind: [[0, 2, 0], [1000, 6, 260], [3000, 14, 270]],
    heat: h => 0.25 + 0.75 * ramp(h, 9.5, 11),
    moist: (h, z) => h < 10 && z < 350 ? 0 : undefined,
  },
  {
    id: 'stratus-overcast', title: 'Stratocumulus overcast',
    note: 'Saturated deck 900–1,300 m AGL under a 1.2 km inversion; heating at a fifth of clear sky, drizzle.',
    date: '2027-11-05', terrainM: 600, tMin: 8, tMax: 11, residualC: 10, dewC: 7, heatWm2: 280,
    lapse: [[1200, 6], [1500, -6], [10000, 6.5]], dry: [[10000, 18]], wind: [[0, 8, 160], [1000, 15, 180], [3000, 20, 220]],
    heat: () => 0.2, moist: (_, z) => within(z, 900, 1300) ? 0.2 : undefined, precip: () => 0.2,
  },
  {
    id: 'high-desert', title: 'High desert',
    note: 'Terrain 1.5 km, dewpoint −10 °C, 8 °C/km background lapse rate.',
    date: '2027-06-20', terrainM: 1500, tMin: 12, tMax: 34, residualC: 26, dewC: -10, heatWm2: 450, lapse: [[10000, 8]],
    dry: [[10000, 25]], wind: [[0, 8, 220], [2000, 14, 230], [5000, 25, 240]],
  },
  HUMID_POPCORN,
  {
    ...HUMID_POPCORN, id: 'cu-under-deck', title: 'Cu under a deck',
    note: '16 h · Gap above Cu',
    moist: (h, z) => within(h, 11, 18) && within(z, 1750, 2050) ? 0.5 : undefined,
  },
  {
    id: 'spread-out', title: 'Cumulus spreading out',
    note: 'Inversion at 1.7–2.0 km AGL over moist low levels: stratocumulus sheet from 12 h halves the heating.',
    date: '2027-05-15', terrainM: 600, tMin: 9, tMax: 21, residualC: 15, dewC: 9, heatWm2: 320,
    lapse: [[1700, 7], [2000, -3], [10000, 6.5]], dry: [[10000, 15]], wind: LIGHT_WEST,
    heat: h => 1 - 0.5 * ramp(h, 12, 14), moist: (h, z) => h >= 12 && within(z, 1500, 1900) ? 0.5 : undefined,
  },
  {
    id: 'cirrus-shield', title: 'Warm front approaching',
    note: 'Cirrus above 7 km all day, altostratus from 4.5 km after 14 h; heating falls to 40% by 16 h under a backing southerly.',
    date: SPRING, terrainM: 600, tMin: 8, tMax: 18, residualC: 14, dewC: 3, heatWm2: 320, lapse: STANDARD,
    dry: [[10000, 16]], wind: [[0, 8, 160], [1500, 15, 190], [4000, 30, 220], [8000, 50, 240]],
    heat: h => 1 - 0.6 * ramp(h, 10, 16),
    moist: (h, z) => z >= 4500 && h >= 14 ? 0.5 : z >= 7000 ? 1 : undefined,
  },
  {
    id: 'cold-front', title: 'Cold front',
    note: 'Southwest flow until 14 h; frontal rain band 13–15 h, then northwest wind, 6 °C colder air below 1.5 km and dewpoint 8 °C lower.',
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
