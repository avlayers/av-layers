/**
 * The texts of the guide, with quantities in SI units, such as `{height 300}`, for `fillQuantities` in @av/pilot. Those about the sky are in
 * @av/sky (WORDS), because the readout of a touched picture uses them too.
 */
import { RIDGE } from '@av/feed';
import { ALOFT, CLEARANCE, FAR_OVER, HARD_LIMITS, OFF_SECTOR, SIGHT, type Reason } from '@av/pilot';
import { BASE_ERROR, CHECKED, WORDS, type shapes, type Topic } from '@av/sky';
import { RULES as R } from '@av/air';
import { MIN_CHANGE } from '@av/state';
import { slopeLines } from '@av/tokens';
import type { IconName } from '@av/tokens/icons';
import type { Colour } from '../map/layers.ts';
import type { View } from './skies/paint.ts';

/** What a sign means, and details in small type. */
export type Entry = readonly [text: string, how?: string];
/** What is said on several pages. */
const CLIMB_RATE = `As on the vario in the core: updraft minus {climb ${R.sink}} sink rate`;
const TOP_OF_LIFT = 'Vario at zero, or cloud base';

/* ---- sky: every topic with an example ---- */
export type SkyTopic = readonly [topic: Topic, sky: string, view: View];
export const SKY_TOPICS: readonly (readonly [title: string, topics: readonly SkyTopic[]])[] = [
  [
    'Thermals',
    [
      ['lift', 'spring-thermic', { from: 8.5, to: 20.5, up: 3000 }],
      ['shear', 'shear-no-lift', { from: 8.5, to: 20.5, up: 3000 }],
      ['cumulus', 'cumulus-streets', { from: 8.5, to: 20.5, up: 3200 }],
      ['spread', 'spreading', { from: 8.5, to: 20.5, up: 3200 }]
    ]
  ],
  [
    'Stability and cloud',
    [
      ['inversion', 'inversion-cap', { from: 7.5, to: 20.5, up: 2600 }],
      ['cold', 'stable-winter', { from: 5.5, to: 14.5, up: 1500 }],
      ['deck', 'stratus-overcast', { from: 6.5, to: 20.5, up: 3000 }],
      ['high-cloud', 'high-cloud', { up: 3400 }],
      ['sink', 'high-pressure', { up: 3400 }],
      ['haze', 'haze', { up: 2600 }]
    ]
  ],
  [
    'Thunderstorms and fronts',
    [
      ['tower', 'overdevelopment', { from: 10.5, to: 20.5, up: 6500 }],
      ['storm', 'humid-popcorn', { from: 12.5, to: 20.5, up: 5200 }],
      ['dry', 'dry-lightning', { from: 11.5, to: 20.5, up: 4600 }],
      ['front', 'cold-front', { from: 9.5, to: 19.5, up: 3400 }],
      ['breeze', 'sea-breeze', { from: 8.5, to: 18.5, up: 2600 }],
      ['outflow', 'outflow', { from: 11.5, to: 20.5, up: 3400 }]
    ]
  ],
  [
    'Precipitation and fog',
    [
      ['rain', 'annecy', { up: 3400 }],
      ['snow', 'snow-showers', { up: 2800 }],
      ['sleet', 'sleet', { up: 2400 }],
      ['freezing-rain', 'freezing-rain', { up: 2600 }],
      ['fog', 'fog-burnoff', { from: 5.5, to: 14.5, up: 1500 }],
      ['freeze', 'annecy', { up: 3400, key: 'fr' }],
      ['icing', 'coronet', { up: 3400 }]
    ]
  ],
  [
    'Wind',
    [
      ['limit', 'ridge-wind', { from: 6.5, to: 20.5, up: 3200, isWindy: true }],
      ['wave', 'mountain-wave', { from: 7.5, to: 19.5, up: 6200 }]
    ]
  ],
  [
    'Missing data',
    [
      ['missing', 'levels-from-noon', { up: 3400 }],
      ['outlook', 'far-ahead', { up: 3400, pale: true }]
    ]
  ]
];

/* ---- the chart ---- */
export const CHART_COLOUR: Entry = [CLIMB_RATE];
/** The lines of the windgram, by their class in sky.css. */
export const CHART_LINES: readonly (readonly [name: string, title: string, ...entry: Entry])[] = [
  ['lift-edge', 'Top of lift', TOP_OF_LIFT],
  ['dry-top', 'Top of lift without cloud', 'Only where cloud base is lower'],
  ['mixed-top', 'Top of thermals', 'Above the top of lift: too weak to climb'],
  ['inversion', WORDS.inversion.name, 'Warmer air above. Thickness: strength'],
  ['condensation', 'Condensation level', 'Cumulus where thermals reach it'],
  ['freezing-level', WORDS.freeze.name, '{temperature 0}'],
  ['isotherm', 'Isotherms', 'Equal temperature']
];
export type ChartRow = 'climb' | 'torn' | 'suck' | 'cover' | 'ground' | 'model' | 'humid' | 'barb';
export const CHART_ROWS: readonly (readonly [id: ChartRow, title: string, ...entry: Entry])[] = [
  ['climb', 'Strongest climb', 'For each hour'],
  ['torn', WORDS.shear.name, WORDS.shear.means],
  [
    'suck',
    'Cloud suck',
    'Strong lift below the base and in the cloud',
    `Cumulus from {height ${R.suckDepth}} depth, climb from {climb ${R.suckClimb}}`
  ],
  ['cover', 'Cloud cover', 'Dark: overcast'],
  ['ground', 'Ground temperature', '{height 2} above the ground'],
  [
    'model',
    'Model ground',
    'The smoothed terrain of the model. Real peaks and valleys can be higher or lower',
    'Fog found on it is drawn down to the valley'
  ],
  ['humid', 'Humid air', `Relative humidity from ${R.humid * 100}%`],
  ['barb', 'Wind', `Amber from {wind ${ALOFT.care}}, red from {wind ${ALOFT.no}}`]
];

/** The looks of the clouds, from hour to hour. */
interface CloudSample {
  readonly look: shapes.CloudLook;
  readonly name: string;
  /** 0 to 1. */
  readonly cover: number;
  readonly isLayer: boolean;
}
export const CHART_CLOUDS: readonly CloudSample[] = [
  { look: 'white', name: 'Cumulus', cover: 0.5, isLayer: false },
  { look: 'grey', name: 'Spreading', cover: 0.85, isLayer: false },
  { look: 'dark', name: 'Storm', cover: 1, isLayer: false },
  { look: 'few', name: `Cloud to ${R.coverBroken * 100}%`, cover: 0.3, isLayer: true },
  { look: 'broken', name: `Cloud to ${R.coverFull * 100}%`, cover: 0.65, isLayer: true },
  { look: 'grey', name: 'Overcast', cover: 1, isLayer: true }
];

/* ---- days ---- */
/** Height of the picture for days with something to see far above the lift, m above the ground. */
export const TALL: Readonly<Record<string, number>> = {
  'mountain-wave': 6200,
  overdevelopment: 4600,
  'loaded-gun': 4600,
  'dry-lightning': 4600,
  'high-cloud': 3400,
  'high-pressure': 3400
};

/* ---- signs ---- */
export const CALLS = {
  ok: ['Wind, gusts and weather within limits'],
  care: [
    `Wind or gusts over limit, light rain, thunderstorm within {distance ${R.stormAround}}`,
    'Symbol: limiting factor'
  ],
  no: [
    `Far over limit, rain, cloud, lee, thunderstorm within {distance ${R.stormNear}}`,
    `Far over limit: by ${Math.round((FAR_OVER - 1) * 100)}%, or over it and above {wind ${HARD_LIMITS.wind}}, gusts {wind ${HARD_LIMITS.gust}}`
  ],
  soft: ['Approximate forecast, missing data, or day 4 and later', 'Also with an estimated launch sector'],
  unknown: ['No forecast for this location or time, or no signal']
} as const satisfies Record<string, Entry>;
/** The warnings of a launch, whose signs are also above the hours. */
export const WARNINGS: readonly Reason[] = [
  ...(['wind', 'gust', 'behind', 'across', 'sector-edge', 'aloft', 'lee', 'jump'] as const),
  ...(['storm', 'rain', 'in-cloud', 'sight', 'airspace', 'dark'] as const)
];
export const BAR = {
  hill: ['Height: top of lift AGL. Colour: climb rate', 'Flat: night, rain or storm'],
  line: ['In limits, marginal. Thin: no-go', 'Dashed: some data missing. Dotted: no data'],
  turned: ['Change since the previous run', `From ${MIN_CHANGE} flyable hours. Marginal hours count half`]
} as const satisfies Record<string, Entry>;

/** Whose hours they are while no launch is open. */
export const ON_MAP =
  'Without an open launch: launch with the orange ring, nearest to the map centre, or the centre itself';

export type NumberId =
  | 'wind'
  | 'from'
  | 'aloft'
  | 'top'
  | 'jump'
  | 'climb'
  | 'base'
  | 'freeze'
  | 'get'
  | 'need'
  | 'tight'
  | 'flown'
  | 'along'
  | 'models'
  | 'runs'
  | 'temperature'
  | 'dew'
  | 'trigger';
type Row = readonly [id: NumberId, title: string, ...entry: Entry];
export const NUMBERS: readonly (readonly [title: string, rows: readonly Row[]])[] = [
  [
    'Launch',
    [
      [
        'wind',
        'Wind',
        'Mean and gusts at launch height',
        'Amber: marginal. Red: no-go. Question mark: no gust data. Underestimated where model terrain is far below launch'
      ],
      [
        'from',
        'Wind direction',
        `Arrow: downwind, from {wind ${OFF_SECTOR.care}}. Dark green: good sectors. Pale green: possible sectors`,
        `Possible sectors: amber from {wind ${OFF_SECTOR.no}}. Other directions: amber from {wind ${OFF_SECTOR.care}}, red from {wind ${OFF_SECTOR.no}}. Dashed: estimated from slope aspect`
      ],
      [
        'aloft',
        'Wind aloft',
        `Maximum up to {height ${R.aloft}} AGL`,
        `Marginal from {wind ${ALOFT.care}}, no-go from {wind ${ALOFT.no}}`
      ],
      ['top', 'Top of lift', `${TOP_OF_LIFT}. MSL`, 'Tap the scale: heights AGL'],
      [
        'jump',
        'Wind shear on tow',
        `Between {height ${R.towLow}} and {height ${R.towHigh}} AGL`,
        `Marginal from {wind ${R.towJump}}`
      ],
      ['climb', 'Climb rate', CLIMB_RATE, 'Colours as in the windgram'],
      ['base', 'Cloud base', 'Cumulus base, MSL', BASE_ERROR],
      ['freeze', 'Freezing level', 'Highest {temperature 0} crossing, MSL']
    ]
  ],
  [
    'Glide',
    [
      ['get', 'Achievable glide ratio', 'Polar, wind and sinking air'],
      ['need', 'Required glide ratio', 'Distance ÷ usable height', 'Minimum arrival height included'],
      [
        'tight',
        'Terrain clearance',
        'Minimum AGL along the path',
        `Path routed around ridges. Critical below {height ${CLEARANCE}}. Trees, cables and lee sink not modelled`
      ]
    ]
  ],
  [
    'Route',
    [
      [
        'flown',
        'Flight profile',
        'Climbs to near the top of lift, and glides between them',
        'Times: ETA at the turnpoints, at the set average speed'
      ],
      ['along', 'Wind component', '+ tailwind, − headwind', 'At flight altitude, included in the ETA']
    ]
  ],
  [
    'Model comparison',
    [
      ['models', 'Models', 'Name and grid spacing. Pale: not active', 'Large spread: low confidence'],
      ['runs', 'Runs', 'Start times of the last runs', 'Large change between runs: low confidence']
    ]
  ],
  [
    'Sounding',
    [
      ['temperature', 'Temperature', 'Vertical: dry-adiabatic. Leaning right: stable'],
      ['dew', 'Dew point', 'Meets temperature at saturation', 'Small spread: moist layer'],
      [
        'trigger',
        'Trigger temperature',
        'Valley temperature for thermals above launch',
        'Dry adiabat through the warmest layer up to launch'
      ]
    ]
  ]
];

/* ---- map ---- */
export const LAYER: Readonly<Record<Colour, Entry>> = {
  climb: [`${CLIMB_RATE}. No colour: no lift`, 'Average core. Strongest cores: higher'],
  top: [`${TOP_OF_LIFT}. MSL. No colour: no lift`],
  base: ['Cumulus base, MSL. No colour: no cumulus', BASE_ERROR],
  stars: ['Climb rate, top of lift and wind, 0 to 5', 'For comparing regions'],
  ridge: [
    'Dynamic lift on windward slopes',
    `Wind {height ${RIDGE.above}} AGL, {climb ${RIDGE.sink}} sink rate subtracted. No colour: lee, strong wind, stable air, night. Validated at one site`
  ],
  vertical: ['Warm: rising. Brown: sinking', 'Grid-cell mean: convergence, terrain, wave. Thermals not resolved'],
  xc: ['Reachable XC distance from launch, open or closed triangle', 'Arrows: best open course'],
  speed: [
    'At the altitude of the slider',
    `Amber and red: at the surface by your limits, above it from {wind ${ALOFT.care}} and {wind ${ALOFT.no}}`
  ],
  gust: ['{height 10} AGL', 'Underestimated at exposed launches'],
  cape: [
    'Convective available potential energy, J/kg',
    `Below ${R.stormCape}: thunderstorms unlikely. Above 1000: rapid development`
  ],
  cover: ['Low, medium and high cloud combined'],
  sight: [
    `No colour: above {distance ${R.haze}}`,
    `Marginal below {distance ${SIGHT.care}}. No-go below {distance ${SIGHT.no}}, up to {height ${SIGHT.near}} AGL. GFS and RRFS only`
  ]
};
export const HATCHED: Entry = ['No data, or wind altitude below the ground'];
export const XC_HAZARD: Entry = ['XC hazard: strong wind, gusts, rain, storm or low cloud'];
export const MEETING: Entry = ['Winds meet near the ground: rising air', 'Not with GFS'];
export const WIND = {
  speeds: 'Wind speed at each barb',
  numbers: 'Value at that point',
  peaks: 'Maximum and minimum in view'
} as const;
export const ZONES = {
  roof: ['Class and lower limit, MSL', 'Below it: no clearance required. Tap: vertical section'],
  ground: ['From GND', 'Clearance required']
} as const satisfies Record<string, Entry>;
export const ZONE_KINDS = [
  ['ctl', 'Clearance required'],
  ['radio', 'Radio or transponder mandatory'],
  ['nogo', 'Prohibited: P. Restricted: R, TRA, TSA', 'Activation times: NOTAM'],
  ['danger', 'Danger area: Q', 'Activation times: NOTAM'],
  ['notice', 'Unrestricted', 'Gliding sectors, for example']
] as const;
export const RELIEF = {
  sun: 'Light: sun position at the selected hour',
  lines: [
    [slopeLines.lift, 'Top of lift'],
    [slopeLines.base, 'Cloud base'],
    [slopeLines.freezing, 'Freezing level']
  ],
  stand: 'View from launch'
} as const;

/* ---- accuracy ---- */
export const ACCURACY = {
  grid: 'A 7 km cell covers an entire side valley. Single slopes not resolved',
  clouds: 'Cumulus observed at airports, by forecast:',
  against: `GFS, July, ${CHECKED.airports} US airports. Other models not validated`,
  base: `${BASE_ERROR}. 40% off by more than {height ${CHECKED.base.far}}`,
  storms: CHECKED.storms,
  last: 'Observed weather takes precedence'
} as const;
export const CLOUDY = [
  ['Clear', 33],
  ['Possible', 50],
  ['Cumulus', 57],
  ['Spreading', 73]
] as const;
export const NOT_FORECAST: readonly (readonly [IconName, ...Entry])[] = [
  ['lee', 'Rotor and lee turbulence', 'Rule: strong wind over the ridge is a no-go'],
  ['flag', 'Local valley wind strength'],
  ['storm', 'Outflow of single cells'],
  ['wind', 'Dust devils, cables, traffic']
];

/* ---- controls ---- */
export type Gesture = 'tap' | 'hold' | 'swipe' | 'pull-up' | 'pull-down' | 'move';
/** `mouse`: the text in the wide layout if it differs, null for what that layout does not have. */
export type ControlRow = readonly [sign: Gesture | IconName, text: string, mouse?: string | null];
export const CONTROLS: readonly (readonly [title: string, rows: readonly ControlRow[]])[] = [
  [
    'Timeline',
    [
      ['swipe', 'Drag: hour or day', 'Drag: hour'],
      ['play', 'Play all days']
    ]
  ],
  [
    'Panel',
    [
      ['pull-up', 'Pull up: windgram, then all charts', null],
      ['pull-down', 'Pull down: close', null],
      ['swipe', 'Swipe the launch picture: hour', null],
      [
        'tap',
        'Touch the windgram: altitude, wind, temperature, humidity, climb rate',
        'Press the windgram: altitude, wind, temperature, humidity, climb rate'
      ],
      [
        'hold',
        'Hold a sign, a button, an hour or a day: what it says. Nothing changes',
        'Rest on a sign, a button, an hour or a day: what it says'
      ]
    ]
  ],
  [
    'Map',
    [
      ['tap', 'Tap: forecast for the point. Tap its mark: close', 'Click: forecast for the point'],
      ['hold', 'Long press: forecast, also over a glide or route', 'Right click: forecast, also over a glide or route'],
      ['move', 'Drag the altitude slider: wind at that altitude'],
      ['swipe', 'Swipe the legend: next layer', 'Drag the legend: next layer']
    ]
  ],
  ['3D view', [['move', 'Drag: rotate. Two fingers: pan', 'Drag: rotate. Right button or Shift: pan']]],
  [
    'Glide and route',
    [
      ['tap', 'Tap the map: goal or turnpoint', 'Click the map: goal or turnpoint'],
      ['move', 'Drag start, goal or turnpoint. Small handle: new turnpoint'],
      ['swipe', 'Drag along the route profile: time, altitude, wind, climb rate'],
      ['swipe', 'Drag a value sideways: adjust'],
      ['edit', 'Freehand route']
    ]
  ]
];
