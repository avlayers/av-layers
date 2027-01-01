/** The reasons of a verdict in order of priority, with their icon and name. */
export const REASONS = {
  closed: { icon: 'lock', name: 'Closed to PG' },
  unlisted: { icon: 'help', name: 'Status not listed' },
  missing: { icon: 'help', name: 'No forecast' },
  offline: { icon: 'nosignal', name: 'No signal' },
  beyond: { icon: 'ridge', name: 'Beyond terrain data' },
  dark: { icon: 'moon', name: 'Night' },
  dusk: { icon: 'moon', name: 'Twilight' },
  storm: { icon: 'storm', name: 'Thunderstorm' },
  'storm-near': { icon: 'storm', name: 'Storms nearby' },
  'storm-grow': { icon: 'storm', name: 'Storm risk' },
  'storm-unchecked': { icon: 'storm', name: 'No storm data' },
  rain: { icon: 'rain', name: 'Rain' },
  showers: { icon: 'rain', name: 'Showers' },
  'light-rain': { icon: 'rain', name: 'Light rain' },
  'rain-unchecked': { icon: 'help', name: 'No rain data' },
  airspace: { icon: 'air', name: 'Airspace' },
  'air-unchecked': { icon: 'air', name: 'No airspace data' },
  'start-unchecked': { icon: 'glide', name: 'No launch data' },
  'too-low': { icon: 'sink', name: 'Goal out of reach' },
  terrain: { icon: 'ridge', name: 'Terrain conflict' },
  just: { icon: 'sink', name: 'Low margin' },
  'in-cloud': { icon: 'cloud', name: 'In cloud' },
  'over-cloud': { icon: 'cloud', name: 'Cloud below' },
  'low-cloud': { icon: 'cloud', name: 'Low cloud' },
  'cloud-close': { icon: 'cloud', name: 'Near cloud base' },
  'cloud-unchecked': { icon: 'cloud', name: 'No cloud base data' },
  sight: { icon: 'haze', name: 'Low visibility' },
  'gust-far': { icon: 'gust', name: 'Gusts over limit' },
  gust: { icon: 'gust', name: 'Gusts over limit' },
  'gust-near': { icon: 'gust', name: 'Gusts nearby' },
  'gust-unchecked': { icon: 'gust', name: 'No gust data' },
  'wind-far': { icon: 'sock', name: 'Wind over limit' },
  wind: { icon: 'sock', name: 'Wind over limit' },
  behind: { icon: 'behind', name: 'Tailwind' },
  across: { icon: 'cross', name: 'Crosswind' },
  'sector-edge': { icon: 'sector', name: 'Edge of launch sector' },
  aloft: { icon: 'aloft', name: 'Strong wind aloft' },
  'aloft-unchecked': { icon: 'aloft', name: 'No wind aloft data' },
  jump: { icon: 'shear', name: 'Wind shear on tow' },
  'jump-unchecked': { icon: 'shear', name: 'No wind shear data' },
  lee: { icon: 'lee', name: 'Lee side' },
  'lee-maybe': { icon: 'lee', name: 'Lee side possible' },
  'lee-unchecked': { icon: 'guessed', name: 'Launch sector estimated' },
  'sector-unlisted': { icon: 'guessed', name: 'Launch sector not listed' },
  'slow-ground': { icon: 'wind', name: 'Low ground speed' },
  headwind: { icon: 'wind', name: 'Headwind' },
  'still-air': { icon: 'wind', name: 'Still air' },
  'no-lift': { icon: 'sink', name: 'No lift' },
  'weak-lift': { icon: 'lift', name: 'Weak lift' },
  'low-top': { icon: 'top', name: 'Low top of lift' },
  outlook: { icon: 'clock', name: 'Day 4 or later' },
  nearby: { icon: 'near', name: 'Approximate forecast' }
} as const satisfies Record<string, { readonly icon: string; readonly name: string }>;
export type Reason = keyof typeof REASONS;
export const nameOf = (reason: Reason | null): string => (reason ? REASONS[reason].name : '');
interface OnTheWay {
  readonly reason: Reason | null;
  /** The airspace that is met. */
  readonly zone: { readonly name: string } | null;
}
/** The reason against a glide or a route, with the name of the airspace if that is the reason. */
export const wayReason = ({ reason, zone }: OnTheWay): string =>
  reason === 'airspace' && zone ? zone.name : nameOf(reason);
