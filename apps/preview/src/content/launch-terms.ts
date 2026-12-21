/** The terms shared by launch forecasts and the full map glossary. */
export const TERMS = {
  tol: {
    label: 'TOL (Top of lift)',
    plain: 'The highest altitude thermals are expected to carry you before the air stops rising.',
    group: 'Lift & sky'
  },
  'peak-net': {
    label: 'Peak net / Dry climb',
    plain: 'Strongest expected climb rate in a thermal after subtracting a typical glider sink rate.',
    group: 'Lift & sky'
  },
  'cloud-base': {
    label: 'Cloud base',
    plain: 'Altitude where rising thermal air cools enough to form flat-bottomed cumulus clouds.',
    group: 'Lift & sky'
  },
  sheared: {
    label: 'Sheared',
    plain: 'Wind speed or direction changes sharply with height, breaking thermals up and making climbs bumpy.',
    group: 'Lift & sky'
  },
  windgram: {
    label: 'Windgram',
    plain: 'Hour-by-hour chart of wind, thermals, and cloud layers stacked from ground to sky.',
    group: 'Charts, models & route'
  },
  sounding: {
    label: 'Sounding (Skew-T)',
    plain: 'Vertical temperature and moisture profile showing how unstable the air is and where clouds form.',
    group: 'Charts, models & route'
  },
  meteogram: {
    label: 'Meteogram',
    plain: 'Time chart of surface wind, gusts, cloud cover, and rain across the forecast days.',
    group: 'Charts, models & route'
  },
  'model-ground': {
    label: 'Model ground',
    plain: 'The weather model’s smoothed terrain height; real peaks and valleys can be higher or lower.',
    group: 'Charts, models & route'
  },
  'grid-edge': {
    label: 'Grid edge',
    plain: 'Within 15 km of a regional model border, so nearby hazards outside it may be missed.',
    group: 'Charts, models & route'
  }
} as const;
