// Weather situations a pilot meets, each as a synthetic day at the fixture site. See sounding.ts for the column model.

import type { Scenario, Winds } from './sounding.ts';

const SPRING = '2027-04-24', SUMMER = '2027-07-15', AUTUMN = '2027-10-12', WINTER = '2027-01-20';
const STANDARD = [[10000, 6.5]] as const;
const LIGHT_WEST: Winds = [[0, 6, 280], [1500, 10, 290], [3000, 16, 290], [6000, 30, 280]];
/** 0 before `from`, 1 after `to`, linear between (local hours). */
const ramp = (h: number, from: number, to: number) => Math.min(1, Math.max(0, (h - from) / (to - from)));
const within = (x: number, lo: number, hi: number) => x >= lo && x <= hi;

export const SCENARIOS: readonly Scenario[] = [
  {
    id: 'spring-thermic', title: 'Classic spring thermal day',
    summary: 'Cool dawn, strong sun, steady lapse rate. The dome grows to about 2.5 km by mid-afternoon with a few cumulus at the top.',
    date: SPRING, terrainM: 600, tMin: 6, tMax: 22, residualC: 13, dewC: 2, heatWm2: 330, lapse: STANDARD,
    dry: [[3000, 14], [10000, 20]], wind: LIGHT_WEST,
  },
  {
    id: 'blue-day', title: 'Blue thermals under high pressure',
    summary: 'Very dry air: thermals reach 3 km but the condensation level sits far above, so no cumulus mark them.',
    date: SPRING, terrainM: 600, tMin: 8, tMax: 26, residualC: 16, dewC: -6, heatWm2: 360, lapse: STANDARD,
    dry: [[10000, 22]], wind: [[0, 4, 200], [2000, 8, 240], [5000, 15, 260]],
  },
  {
    id: 'cumulus-streets', title: 'Post-frontal cumulus streets',
    summary: 'Cold air aloft behind a front: steep lapse, low cumulus base near 1.7 km and a uniform northwest wind that lines the clouds up in streets.',
    date: '2027-04-10', terrainM: 600, tMin: 2, tMax: 14, residualC: 7, dewC: 0, heatWm2: 300, lapse: [[10000, 7.5]],
    dry: [[10000, 10]], wind: [[0, 12, 310], [1000, 18, 310], [3000, 24, 305], [6000, 35, 300]],
  },
  {
    id: 'inversion-cap', title: 'Subsidence inversion lid',
    summary: 'A warm, dry layer at 800–1100 m stops every thermal near 1 km. Hazy and humid underneath, weak and crowded climbs.',
    date: SUMMER, terrainM: 600, tMin: 16, tMax: 28, residualC: 22, dewC: 14, heatWm2: 300,
    lapse: [[800, 7], [1100, -12], [10000, 6.5]], dry: [[10000, 25]], wind: [[0, 4, 180], [1000, 6, 220], [3000, 12, 260]],
  },
  {
    id: 'shear-no-lift', title: 'Strong wind shears thermals apart',
    summary: 'A tight pressure gradient: 20 kt at the surface rising to 45 kt at 2 km. The sun still mixes 1.5 km, but the thermals tear apart; gusts and red barbs dominate.',
    date: SPRING, terrainM: 600, tMin: 8, tMax: 17, residualC: 12, dewC: 0, heatWm2: 220, lapse: STANDARD,
    dry: [[10000, 15]], wind: [[0, 20, 240], [500, 30, 245], [1000, 38, 250], [2000, 45, 255], [4000, 60, 260]],
  },
  {
    id: 'overdevelopment', title: 'Overdevelopment to thunderstorms',
    summary: 'Humid, unstable summer air with high CAPE. Cumulus at 1.4 km grow into towers after 14:00; resolved ascent, rain and anvil shade shut the thermals down.',
    date: SUMMER, terrainM: 600, tMin: 19, tMax: 31, residualC: 25, dewC: 20, heatWm2: 340, lapse: [[10000, 6.8]],
    dry: [[10000, 8]], wind: [[0, 5, 220], [3000, 12, 240], [8000, 25, 250]],
    heat: h => 1 - 0.6 * ramp(h, 15, 17),
    moist: (h, z) => within(h, 14, 19) && within(z, 1400, 9000) ? 0.5 : undefined,
    ascent: (h, z) => within(z, 1500, 10000) ? 4 * ramp(h, 13, 15) * (1 - ramp(h, 18, 20)) * Math.sin(Math.PI * (z - 1500) / 8500) : 0,
    precip: h => within(h, 16, 18) ? 9 : 0,
  },
  {
    id: 'sea-breeze', title: 'Sea breeze front arrives',
    summary: 'A coastal plain heats well until 13:00, then cool onshore air from the southeast undercuts the mixed layer. Thermals collapse and the surface wind swings round.',
    date: '2027-06-05', terrainM: 5, tMin: 14, tMax: 26, residualC: 20, dewC: 12, heatWm2: 330, lapse: STANDARD,
    dry: [[10000, 15]],
    wind: h => h < 13 ? [[0, 6, 300], [1000, 10, 280], [3000, 18, 270]]
      : h < 14 ? [[0, 10, 200], [500, 8, 230], [1000, 10, 270], [3000, 18, 270]]
      : [[0, 14, 150], [400, 10, 160], [800, 6, 230], [1500, 10, 280], [3000, 18, 270]],
    heat: h => 1 - 0.6 * ramp(h, 12.5, 14),
    moist: (h, z) => h >= 14 && z < 400 ? 3 : undefined,
  },
  {
    id: 'mountain-wave', title: 'Mountain wave over a stable layer',
    summary: 'Strong cross-ridge wind over a stable layer near ridge top. Thermals stay weak, but persistent wave ascent fills 1.5–7 km with a lenticular near 3.7 km.',
    date: '2027-03-08', terrainM: 600, tMin: -2, tMax: 8, residualC: 4, dewC: -8, heatWm2: 150,
    lapse: [[1200, 6], [1800, -2], [10000, 6.5]], dry: [[10000, 14]],
    wind: [[0, 12, 300], [1000, 30, 300], [2000, 40, 295], [4000, 55, 290], [8000, 70, 285]],
    moist: (_, z) => within(z, 3400, 4100) ? 0.5 : undefined,
    ascent: (_, z) => within(z, 1500, 7000) ? 1.5 * Math.sin(Math.PI * (z - 1500) / 5500) : 0,
  },
  {
    id: 'ridge-wind', title: 'Stable ridge-soaring wind',
    summary: 'Steady 18–22 kt northwest wind in stable air. Little thermal depth: lift comes from the slope, not the sun.',
    date: AUTUMN, terrainM: 600, tMin: 6, tMax: 14, residualC: 11, dewC: -2, heatWm2: 180, lapse: [[10000, 5]],
    dry: [[10000, 14]], wind: [[0, 15, 310], [500, 20, 315], [2000, 24, 310], [5000, 35, 300]],
  },
  {
    id: 'stable-winter', title: 'Stable winter high',
    summary: 'Short day, weak sun and an elevated inversion at 600 m. The surface mixes only a 200–300 m bubble of weak lift: nothing to climb in.',
    date: WINTER, terrainM: 600, tMin: -8, tMax: 1, residualC: -3, dewC: -12, heatWm2: 80,
    lapse: [[600, -3], [10000, 6]], dry: [[10000, 10]], wind: [[0, 3, 30], [1000, 6, 300], [4000, 20, 290]],
  },
  {
    id: 'fog-burnoff', title: 'Valley fog burns off late',
    summary: 'A saturated valley at dawn: fog holds the heating back until about 10:00, then thermals start late and peak near 2 km after 15:00.',
    date: AUTUMN, terrainM: 600, tMin: 7, tMax: 20, residualC: 13, dewC: 7, heatWm2: 280, lapse: STANDARD,
    dry: [[10000, 12]], wind: [[0, 2, 0], [1000, 6, 260], [3000, 14, 270]],
    heat: h => 0.25 + 0.75 * ramp(h, 9.5, 11),
    moist: (h, z) => h < 10 && z < 350 ? 0 : undefined,
  },
  {
    id: 'stratus-overcast', title: 'Stratocumulus overcast',
    summary: 'A moist deck under an inversion at 1.2 km blocks the sun all day. A few tenths of a degree of warming, drizzle and no thermals.',
    date: '2027-11-05', terrainM: 600, tMin: 8, tMax: 11, residualC: 10, dewC: 7, heatWm2: 280,
    lapse: [[1200, 6], [1500, -6], [10000, 6.5]], dry: [[10000, 18]], wind: [[0, 8, 160], [1000, 15, 180], [3000, 20, 220]],
    heat: () => 0.2, moist: (_, z) => within(z, 900, 1300) ? 0.2 : undefined, precip: () => 0.2,
  },
  {
    id: 'high-desert', title: 'High desert booming day',
    summary: 'Elevated, very dry terrain under a hot sun: a 4 km dry mixed layer and strong, rough thermals with no clouds.',
    date: '2027-06-20', terrainM: 1500, tMin: 12, tMax: 33, residualC: 22, dewC: -4, heatWm2: 450, lapse: [[10000, 7]],
    dry: [[10000, 25]], wind: [[0, 8, 220], [2000, 14, 230], [5000, 25, 240]],
  },
  {
    id: 'humid-popcorn', title: 'Humid summer popcorn cumulus',
    summary: 'Muggy air and a weak lapse rate: cumulus pop at only 1.2 km, climbs are soft and a few late showers form.',
    date: '2027-08-02', terrainM: 600, tMin: 21, tMax: 32, residualC: 26, dewC: 22, heatWm2: 300, lapse: [[10000, 6]],
    dry: [[10000, 8]], wind: [[0, 4, 200], [3000, 8, 230], [8000, 15, 250]], precip: h => within(h, 17, 18) ? 1 : 0,
  },
  {
    id: 'spread-out', title: 'Cumulus spreading out to a sheet',
    summary: 'Cumulus at 1.5 km hit an inversion at 1.8 km and spread into stratocumulus from midday, shading the ground and cutting the afternoon short.',
    date: '2027-05-15', terrainM: 600, tMin: 9, tMax: 21, residualC: 15, dewC: 9, heatWm2: 320,
    lapse: [[1700, 7], [2000, -3], [10000, 6.5]], dry: [[10000, 15]], wind: LIGHT_WEST,
    heat: h => 1 - 0.5 * ramp(h, 12, 14), moist: (h, z) => h >= 12 && within(z, 1500, 1900) ? 0.5 : undefined,
  },
  {
    id: 'cirrus-shield', title: 'Cirrus thickening ahead of a warm front',
    summary: 'High cloud spreads in through the day and lowers to altostratus; the sun weakens and thermals fade early under a backing southerly.',
    date: SPRING, terrainM: 600, tMin: 8, tMax: 18, residualC: 14, dewC: 3, heatWm2: 320, lapse: STANDARD,
    dry: [[10000, 16]], wind: [[0, 8, 160], [1500, 15, 190], [4000, 30, 220], [8000, 50, 240]],
    heat: h => 1 - 0.6 * ramp(h, 10, 16),
    moist: (h, z) => z >= 7000 || (z >= 4500 && h >= 14) ? 2 : undefined,
  },
  {
    id: 'cold-front', title: 'Cold front passage mid-afternoon',
    summary: 'Gusty southwest wind ahead of the front; at 14:00 a band of ascent and rain passes, then the wind veers northwest and gusts.',
    date: SPRING, terrainM: 600, tMin: 10, tMax: 22, residualC: 16, dewC: 10, heatWm2: 300, lapse: STANDARD,
    dry: [[10000, 12]],
    wind: h => h < 14 ? [[0, 12, 220], [1000, 25, 230], [3000, 35, 240]] : [[0, 16, 310], [1000, 25, 310], [3000, 35, 290]],
    heat: h => 1 - 0.6 * ramp(h, 12.5, 14) + 0.4 * ramp(h, 15, 16),
    moist: (h, z) => within(h, 13, 15) && z < 6000 ? 0.5 : undefined,
    ascent: (h, z) => within(h, 13, 15) && z < 6000 ? 1.5 * Math.sin(Math.PI * z / 6000) : 0,
    precip: h => within(h, 13, 15) ? 4 : 0,
  },
];
