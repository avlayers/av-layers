/** A flying area for each time zone, for the first visit. Zones without a flying area of their own have one of a neighbouring zone. */
import type { LatLon } from './geo.ts';

type Home = readonly [lat: number, lon: number, ...zones: readonly string[]];
const HOMES: readonly Home[] = [
  /* Interlaken */ [46.69, 7.86, 'Europe/Zurich', 'Europe/Vaduz', 'Europe/Busingen'],
  /* Annecy */ [
    45.9,
    6.13,
    'Europe/Paris',
    'Europe/Amsterdam',
    'Europe/Brussels',
    'Europe/Luxembourg',
    'Europe/Monaco'
  ],
  /* Allgäu */ [47.55, 10.4, 'Europe/Berlin', 'Europe/Copenhagen'],
  /* Greifenburg */ [46.75, 13.18, 'Europe/Vienna', 'Europe/Prague', 'Europe/Bratislava', 'Europe/Budapest'],
  /* Bassano */ [45.79, 11.73, 'Europe/Rome'],
  /* Tolmin */ [46.25, 13.58, 'Europe/Ljubljana', 'Europe/Zagreb'],
  /* Àger */ [42, 0.76, 'Europe/Madrid', 'Europe/Andorra'],
  /* Peak District */ [53.35, -1.81, 'Europe/London'],
  /* Wicklow */ [53.05, -6.35, 'Europe/Dublin'],
  /* Serra da Estrela */ [40.32, -7.61, 'Europe/Lisbon'],
  /* Bucegi */ [45.45, 25.55, 'Europe/Bucharest', 'Europe/Kiev', 'Europe/Kyiv', 'Europe/Chisinau'],
  /* Sopot */ [42.65, 24.75, 'Europe/Sofia'],
  /* Thessaly */ [39.3, 22.9, 'Europe/Athens'],
  /* Ölüdeniz */ [36.55, 29.13, 'Europe/Istanbul'],
  /* Armenia */ [40.3, 44.6, 'Asia/Yerevan'],
  /* Gudauri */ [42.47, 44.47, 'Asia/Tbilisi'],
  /* Bir */ [32.05, 76.7, 'Asia/Kolkata', 'Asia/Calcutta'],
  /* Pokhara */ [28.25, 83.95, 'Asia/Kathmandu', 'Asia/Katmandu'],
  /* Almaty */ [43.25, 76.95, 'Asia/Almaty'],
  /* Fuji */ [35.4, 138.6, 'Asia/Tokyo'],
  /* New York */ [
    41.7,
    -74.4,
    'America/New_York',
    'America/Toronto',
    'America/Detroit',
    'America/Montreal',
    'America/Indiana/Indianapolis',
    'America/Indianapolis',
    'America/Kentucky/Louisville',
    'America/Louisville'
  ],
  /* Chattanooga */ [35.2, -85.5, 'America/Chicago'],
  /* Colorado */ [39.75, -105.25, 'America/Denver', 'America/Boise'],
  /* Sedona */ [34.8, -111.8, 'America/Phoenix'],
  /* California */ [34.3, -118, 'America/Los_Angeles', 'America/Tijuana'],
  /* Pemberton */ [50.3, -122.8, 'America/Vancouver'],
  /* Golden */ [51.3, -117, 'America/Edmonton'],
  /* Valle de Bravo */ [19.2, -100.13, 'America/Mexico_City'],
  /* Roldanillo */ [4.41, -76.15, 'America/Bogota'],
  /* Lima */ [-12.12, -77.05, 'America/Lima'],
  /* Valadares */ [-18.85, -41.95, 'America/Sao_Paulo'],
  /* Córdoba */ [
    -30.97,
    -64.5,
    'America/Argentina/Buenos_Aires',
    'America/Buenos_Aires',
    'America/Cordoba',
    'America/Argentina/Cordoba'
  ],
  /* Santiago */ [-33.4, -70.5, 'America/Santiago'],
  /* Magaliesberg */ [-25.75, 27.85, 'Africa/Johannesburg'],
  /* Hunter Valley */ [-32.5, 150.8, 'Australia/Sydney', 'Australia/Canberra', 'Australia/ACT'],
  /* Bright */ [-36.73, 146.96, 'Australia/Melbourne'],
  /* Canungra */ [-27.93, 153, 'Australia/Brisbane'],
  /* Adelaide */ [-34.9, 138.7, 'Australia/Adelaide'],
  /* Perth */ [-32, 116.1, 'Australia/Perth'],
  /* Tasmania */ [-42, 147, 'Australia/Hobart'],
  /* Wānaka */ [-44.7, 169.1, 'Pacific/Auckland'],
  /* Oʻahu */ [21.33, -157.7, 'Pacific/Honolulu']
];
/** Null for time zones that are not in the list. */
export function homeOf(zone: string): LatLon | null {
  const home = HOMES.find(([, , ...zones]) => zones.includes(zone));
  return home ? { lat: home[0], lon: home[1] } : null;
}
