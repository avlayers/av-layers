/** Licence-required credits for every forecast data provider. Shared by v1 and v2. */
type ForecastCreditId = 'noaa' | 'dwd' | 'meteoswiss' | 'eccc' | 'wrf';

export interface ForecastCredit {
  readonly id: ForecastCreditId;
  readonly name: string;
  readonly what: string;
  readonly url: string;
  readonly licence?: string;
  readonly licenceUrl?: string;
  readonly modified?: boolean;
  readonly mapName?: string;
}

const CC_BY_4 = {
  licence: 'CC BY 4.0',
  licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
  modified: true
} as const;

export const FORECAST_CREDITS: readonly ForecastCredit[] = [
  { id: 'noaa', name: 'NOAA', what: 'GFS and RRFS', url: 'https://www.noaa.gov/' },
  { id: 'dwd', name: 'DWD', what: 'ICON and ICON-EU', url: 'https://opendata.dwd.de/', ...CC_BY_4 },
  {
    id: 'meteoswiss',
    name: 'MeteoSwiss',
    mapName: 'Source: MeteoSwiss',
    what: 'ICON-CH1 and ICON-CH2',
    url: 'https://opendata.meteoswiss.ch/',
    ...CC_BY_4
  },
  {
    id: 'eccc',
    name: 'ECCC',
    what: 'HRDPS',
    url: 'https://eccc-msc.github.io/open-data/',
    licence: 'Data Servers End-use Licence',
    licenceUrl: 'https://eccc-msc.github.io/open-data/en/licence/'
  },
  { id: 'wrf', name: 'WRF', what: 'Regional models', url: 'https://www2.mmm.ucar.edu/wrf/users/' }
];

export const MODEL_CREDIT_IDS: Readonly<Record<string, readonly ForecastCreditId[]>> = {
  gfs: ['noaa'],
  rrfs: ['noaa'],
  'icon-eu': ['dwd'],
  icon: ['dwd'],
  'icon-ch1': ['meteoswiss'],
  'icon-ch2': ['meteoswiss'],
  hrdps: ['eccc'],
  'av-wrf': ['wrf', 'dwd'],
  'wrf-va-1km': ['wrf', 'noaa'],
  'wrf-nz-alps-1p5km': ['wrf', 'dwd']
};
