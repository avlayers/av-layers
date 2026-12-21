/** The terms shared by launch forecasts and the full map glossary. */
export const TERMS = {
  tol: {
    label: 'TOL (Top of lift)',
    plain: 'Highest altitude reachable in thermals',
    group: 'Lift & sky'
  },
  'peak-net': {
    label: 'Peak net / Dry climb',
    plain: 'Strongest thermal climb after glider sink',
    group: 'Lift & sky'
  },
  'cloud-base': {
    label: 'Cloud base',
    plain: 'Height where rising air cools enough for cloud to form',
    group: 'Lift & sky'
  },
  sheared: {
    label: 'Sheared',
    plain: 'Wind changes with height and breaks up thermals',
    group: 'Lift & sky'
  },
  windgram: {
    label: 'Windgram',
    plain: 'Hourly wind, lift and cloud by height',
    group: 'Charts, models & route'
  },
  sounding: {
    label: 'Sounding (Skew-T)',
    plain: 'Temperature and moisture by height. Shows stability and cloud layers',
    group: 'Charts, models & route'
  },
  meteogram: {
    label: 'Meteogram',
    plain: 'Surface wind, gusts, cloud and rain by hour',
    group: 'Charts, models & route'
  },
  'model-ground': {
    label: 'Model ground',
    plain: 'Smoothed terrain height used by the forecast',
    group: 'Charts, models & route'
  },
  'grid-edge': {
    label: 'Grid edge',
    plain: 'Within 15 km of the model edge. Hazards beyond it may be missed',
    group: 'Charts, models & route'
  }
} as const;
