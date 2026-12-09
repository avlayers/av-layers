// Real forecast days: one local day of a live point forecast each, saved by `pnpm windgram:example`.
import type { SiteForecast } from '../internal-meteo.ts';

interface RealDay {
  readonly id: string;
  /** Place, country and model. */
  readonly title: string;
  /** The weather it shows, one to three words. */
  readonly note: string;
  /** Local date (YYYY-MM-DD) of the saved day. */
  readonly date: string;
  readonly load: () => Promise<{ default: unknown }>;
}

export const REAL_DAYS: readonly RealDay[] = [
  { id: 'alice-springs', title: 'Alice Springs, AU · GFS', note: 'Desert thermals', date: '2026-12-10', load: () => import('./real/alice-springs.json') },
  { id: 'mystic', title: 'Mystic, Bright, AU · GFS', note: 'Blue day', date: '2026-12-10', load: () => import('./real/mystic.json') },
  { id: 'roldanillo', title: 'Roldanillo, CO · GFS', note: 'Tropical overdevelopment', date: '2026-12-09', load: () => import('./real/roldanillo.json') },
  { id: 'wanaka', title: 'Wanaka, NZ · ICON', note: 'Cumulus, gale aloft', date: '2026-12-10', load: () => import('./real/wanaka.json') },
  { id: 'rangitikei', title: 'Rangitikei, NZ · ICON', note: 'Cumulus under an inversion', date: '2026-12-09', load: () => import('./real/rangitikei.json') },
  { id: 'coronet', title: 'Coronet Peak, NZ · WRF 1.5 km', note: 'Northwest gale', date: '2026-12-10', load: () => import('./real/coronet.json') },
  { id: 'annecy', title: 'Annecy, FR · ICON-EU', note: 'Winter overcast', date: '2026-12-10', load: () => import('./real/annecy.json') },
  { id: 'point-mountain', title: 'Point of the Mountain, US · RRFS', note: 'Winter inversion', date: '2026-12-09', load: () => import('./real/point-mountain.json') },
];

export const loadRealDay = async (day: RealDay): Promise<SiteForecast> => (await day.load()).default as SiteForecast;
