/** First-visit examples shared by both maps. The first zone sets the area's local clock. */
type Area = readonly [lat: number, lon: number, name: string, zone: string, ...aliases: string[]];
const HOMES: readonly Area[] = [
  [46.69, 7.86, 'Interlaken', 'Europe/Zurich', 'Europe/Vaduz', 'Europe/Busingen'],
  [45.9, 6.13, 'Annecy', 'Europe/Paris', 'Europe/Amsterdam', 'Europe/Brussels', 'Europe/Luxembourg', 'Europe/Monaco'],
  [47.55, 10.4, 'Allgäu', 'Europe/Berlin', 'Europe/Copenhagen'],
  [46.75, 13.18, 'Greifenburg', 'Europe/Vienna', 'Europe/Prague', 'Europe/Bratislava', 'Europe/Budapest'],
  [45.79, 11.73, 'Bassano', 'Europe/Rome'],
  [46.25, 13.58, 'Tolmin', 'Europe/Ljubljana', 'Europe/Zagreb'],
  [42.0, 0.76, 'Àger', 'Europe/Madrid', 'Europe/Andorra'],
  [53.35, -1.81, 'Peak District', 'Europe/London'],
  [53.05, -6.35, 'Wicklow', 'Europe/Dublin'],
  [40.32, -7.61, 'Serra da Estrela', 'Europe/Lisbon'],
  [45.45, 25.55, 'Bucegi', 'Europe/Bucharest', 'Europe/Kiev', 'Europe/Kyiv', 'Europe/Chisinau'],
  [42.65, 24.75, 'Sopot', 'Europe/Sofia'],
  [39.3, 22.9, 'Thessaly', 'Europe/Athens'],
  [36.55, 29.13, 'Ölüdeniz', 'Europe/Istanbul'],
  [40.3, 44.6, 'Armenia', 'Asia/Yerevan'],
  [42.47, 44.47, 'Gudauri', 'Asia/Tbilisi'],
  [32.05, 76.7, 'Bir', 'Asia/Kolkata', 'Asia/Calcutta'],
  [28.25, 83.95, 'Pokhara', 'Asia/Kathmandu', 'Asia/Katmandu'],
  [43.25, 76.95, 'Almaty', 'Asia/Almaty'],
  [35.4, 138.6, 'Fuji', 'Asia/Tokyo'],
  [
    41.7,
    -74.4,
    'New York',
    'America/New_York',
    'America/Toronto',
    'America/Detroit',
    'America/Montreal',
    'America/Indiana/Indianapolis',
    'America/Indianapolis',
    'America/Kentucky/Louisville',
    'America/Louisville'
  ],
  [35.2, -85.5, 'Chattanooga', 'America/Chicago'],
  [39.75, -105.25, 'Colorado', 'America/Denver', 'America/Boise'],
  [34.8, -111.8, 'Sedona', 'America/Phoenix'],
  [34.3, -118.0, 'California', 'America/Los_Angeles', 'America/Tijuana'],
  [50.3, -122.8, 'Pemberton', 'America/Vancouver'],
  [51.3, -117.0, 'Golden', 'America/Edmonton'],
  [19.2, -100.13, 'Valle de Bravo', 'America/Mexico_City'],
  [4.41, -76.15, 'Roldanillo', 'America/Bogota'],
  [-12.12, -77.05, 'Lima', 'America/Lima'],
  [-18.85, -41.95, 'Valadares', 'America/Sao_Paulo'],
  [
    -30.97,
    -64.5,
    'Córdoba',
    'America/Argentina/Buenos_Aires',
    'America/Buenos_Aires',
    'America/Cordoba',
    'America/Argentina/Cordoba'
  ],
  [-33.4, -70.5, 'Santiago', 'America/Santiago'],
  [-25.75, 27.85, 'Magaliesberg', 'Africa/Johannesburg'],
  [-32.5, 150.8, 'Hunter Valley', 'Australia/Sydney', 'Australia/Canberra', 'Australia/ACT'],
  [-36.73, 146.96, 'Bright', 'Australia/Melbourne'],
  [-27.93, 153.0, 'Canungra', 'Australia/Brisbane'],
  [-34.9, 138.7, 'Adelaide', 'Australia/Adelaide'],
  [-32.0, 116.1, 'Perth', 'Australia/Perth'],
  [-42.0, 147.0, 'Tasmania', 'Australia/Hobart'],
  [-44.7, 169.1, 'Wānaka', 'Pacific/Auckland'],
  [21.33, -157.7, 'Oʻahu', 'Pacific/Honolulu']
];

export function homeOf(zone: string) {
  const found = HOMES.find(row => row.includes(zone, 3));
  if (!found) return null;
  const [lat, lon, name, canonical] = found;
  return { lat, lon, name, zone: canonical };
}
