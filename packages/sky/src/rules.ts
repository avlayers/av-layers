/**
 * Every number that turns forecast values into a drawn thing, in one place.
 * `av` = same threshold as the current site (packages/windgram, packages/soaring); `new` = chosen here and needs a check against flights.
 */
export const RULES = {
  /** Net climb below this is not worth drawing, m/s. (av: sink rate already taken off) */
  climbMin: 0.35,
  /** Temperature gain through a layer that makes it a lid, °C, and the gain that makes it a strong one. (av: any rise; gain is new) */
  lidGain: 0.5,
  lidStrong: 2,
  /** Lids closer together than this are one lid, m. (new) */
  lidJoin: 150,
  /** Cloud humidity where a layer starts to count as cloud, and where it is saturated. (av) */
  cloudRh: 0.83,
  cloudFull: 0.95,
  /** Edge of a saturated layer. (new) */
  cloudEdge: 0.92,
  /** Below this share of sky a layer is only damp air. (av) */
  coverMin: 0.05,
  coverBroken: 0.5,
  coverFull: 0.85,
  /** Cloud touching the ground within this height is fog, m. (new) */
  fogBase: 60,
  /** Air saturated from the ground up to more than this is cloud with rain in it, not fog, m. Its base is then taken this far up. (new) */
  fogDeep: 1200,
  lowBase: 150,
  /** Vertical wind the model resolves above the thermals, m/s. (av) */
  waveUp: 0.6,
  waveStrong: 1.5,
  sinkDown: 0.35,
  /** Wave needs wind, m/s (12 kt), and air that is not already mixing, °C per km. (av) */
  waveWind: 6.2,
  waveLapse: -8,
  /** Change of wind with height that tears thermals, m/s per km. (av) */
  shear: 6,
  /** Wind that changes by this much, m/s, between 50 and 300 m over a tow field is a warning. (new) */
  towJump: 4,
  /** Icing: liquid humidity and temperature range. (av) */
  iceRh: 0.94,
  iceCold: -20,
  /** Cloud tops colder than this turn to ice and spread. (av) */
  glaciated: -20,
  /** Cloud suck: cloud deeper than this over climbs stronger than this. (av) */
  suckDepth: 1000,
  suckClimb: 1.8,
  /** Rain that counts, and light and heavy rain, mm/h. (av) */
  rainMin: 0.1,
  rainHard: 2.5,
  /** Wet-bulb temperature below which it snows, and up to which it is sleet, °C. (av) */
  snow: 0.75,
  sleet: 1.65,
  /** Storm energy worth a warning, and a lot, J/kg. (av) */
  capeSome: 1000,
  capeLots: 1800,
  /** Wind over the pilot's limit: from when it is amber, and from when it is red, times the limit. (av) */
  over: 1.02,
  farOver: 1.35,
  /** New air arriving: turn of the wind, degrees, and wind it needs, m/s. (new) */
  turn: 50,
  turnWind: 2.5,
  /** Sight that counts as haze, and as fog, m. (av: 10 km; fog 1 km) */
  haze: 10000,
  fogSight: 1000
} as const;
