/**
 * The texts of the guide, with quantities in SI units, such as `{height 300}`, for `fillQuantities` in @av/pilot. Those about the sky are in
 * @av/sky (WORDS), because the readout of a touched picture uses them too.
 */
import { RIDGE } from '@av/feed';
import { ALOFT, CLEARANCE, SIGHT, type Limits } from '@av/pilot';
import { CHECKED, RULES as R, type Topic } from '@av/sky';
import { slopeLines } from '@av/tokens';
import { KMH, KNOTS } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { FLYABLE } from '../core/region.ts';
import { MIN_CHANGE } from '../core/trend.ts';
import type { Colour } from '../map/layers.ts';
import { LATE, SPREAD } from '../route/pace.ts';
import type { View } from './skies/paint.ts';

const BASE_ERROR = `Error: half within {height ${CHECKED.base.half}}, 4 in 10 over {height ${CHECKED.base.far}}`;

/* ---- sky: every topic with an example ---- */
const WINDY: Partial<Limits> = { wind: 7, gust: 11, land: 5 };
/** Wind at the landing for each hour of the day bar, m/s. */
const VALLEY = Array.from({ length: 15 }, (_, i) => Math.max(0, 8.4 * Math.sin(((i - 4) / 10) * Math.PI)));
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
    'What limits them',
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
    'Storms and fronts',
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
    'Rain, snow and fog',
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
      ['limit', 'ridge-wind', { from: 6.5, to: 20.5, up: 3200, limits: WINDY }],
      ['valley', 'spring-thermic', { from: 8.5, to: 20.5, up: 2200, limits: WINDY, valley: VALLEY, key: 'va' }],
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

/* ---- days ---- */
/** Height of the picture for days with high clouds, m above the ground. */
export const TALL: Readonly<Record<string, number>> = {
  'mountain-wave': 6200,
  overdevelopment: 6000,
  'humid-popcorn': 5200,
  'loaded-gun': 6000,
  'inverted-v': 4600,
  'high-desert': 4600,
  'cu-under-deck': 5200,
  'dry-lightning': 4600
};

/* ---- signs ---- */
/** What a sign means, and the small print. */
export type Entry = readonly [text: string, how?: string];
export const CALLS = {
  ok: ['All checks in your limits', 'Landing included if known'],
  care: ['Borderline, sign shows why', `Wind just over limit, light rain, storm within {distance ${R.stormAround}}`],
  no: ["Don't fly", `Storm within {distance ${R.stormNear}}, showers, cloud, lee side, wind far over limit`],
  soft: ['In limits, checks missing', 'Always from day four on, and with guessed launch directions'],
  unknown: ['No forecast', 'Offline, place or day not saved']
} as const satisfies Record<string, Entry>;
export const BLANK: Entry = ['No data', 'With loop: tap to retry'];
export const BAR = {
  hill: ['Flyable hours. Height: lift', 'Red line: no'],
  turned: ['Better than the last forecast', `Pointing down: worse. From ${MIN_CHANGE} flyable hours, amber counts half`]
} as const satisfies Record<string, Entry>;

/** Whose hours they are while no launch is open. */
export const ON_MAP = {
  all: `No launch open: hours in which ${FLYABLE * 100}% of the launches on the screen are flyable`,
  one: 'No launch open: launch at the centre of the map'
} as const;

export type NumberId =
  | 'wind'
  | 'from'
  | 'aloft'
  | 'land'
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
  | 'group'
  | 'models'
  | 'runs'
  | 'temperature'
  | 'dew'
  | 'trigger';
type Row = readonly [id: NumberId, title: string, text: string, how: string];
export const NUMBERS: readonly (readonly [title: string, rows: readonly Row[]])[] = [
  [
    'At launch',
    [
      ['wind', 'Wind and gusts', 'Amber, red: over your limit', 'Model ground far below launch: expect more wind'],
      [
        'from',
        'Wind direction',
        'Arrow downwind, launch directions green',
        'Arrow amber, red: wrong direction. Dashed: guessed from the slope'
      ],
      [
        'aloft',
        'Strong wind above',
        `Up to {height ${R.aloft}} above launch`,
        `Amber from {wind ${ALOFT.care}}, red from {wind ${ALOFT.no}}`
      ],
      [
        'land',
        'Landing',
        `Wind {height ${R.overLanding}} above the field`,
        'Question mark: no landing known. Sunny afternoon: expect more'
      ],
      ['top', 'Top of lift', 'Above sea level', 'Higher up: climb below your sink. Tap the scale: above launch'],
      [
        'jump',
        'Wind gradient on tow',
        `Between {height ${R.towLow}} and {height ${R.towHigh}}`,
        `Amber from {wind ${R.towJump}}`
      ],
      [
        'climb',
        'Climb rate',
        'One arrow per m/s, three at most',
        `Core updraft minus {climb ${R.sink}} sink, like a vario`
      ],
      ['base', 'Cloud base', 'Above sea level', BASE_ERROR],
      ['freeze', 'Freezing level', 'Above sea level', 'Several: the highest']
    ]
  ],
  [
    'In a glide',
    [
      ['get', 'Available glide', 'Your wing in this wind', 'Extra sink included'],
      [
        'need',
        'Needed glide',
        'Distance ÷ usable height',
        'Height to spare included. Flag left of the wing: enough, unless terrain is in the way'
      ],
      [
        'tight',
        'Closest to the ground',
        'Least height on the way',
        `Path goes around ridges. Under {height ${CLEARANCE}}: very low. Trees, cables, lee sink not included`
      ]
    ]
  ],
  [
    'On a route',
    [
      ['flown', 'Flight line', 'Thermal to near the top, then glide', 'Times: arrival at the turnpoints'],
      ['along', 'Wind on a leg', 'Plus tailwind, minus headwind', 'At flying height, included in the times'],
      [
        'group',
        'Group',
        `Your speed, ${SPREAD * 100}% slower, ${SPREAD * 100}% faster`,
        `Ring: landing if started ${LATE * 60} min later`
      ]
    ]
  ],
  [
    'Comparing forecasts',
    [
      ['models', 'Models', 'Grid size in km. Bold: in use', 'Far apart: uncertain day'],
      ['runs', 'Runs', 'Older forecasts, age in hours', 'Still changing: uncertain day']
    ]
  ],
  [
    'In the sounding',
    [
      ['temperature', 'Temperature', 'Red. Leaning right: inversion', 'Dry thermal: straight up'],
      ['dew', 'Dew point', 'Blue. Touching red: cloud', 'Small gap: damp air'],
      ['trigger', 'Trigger temperature', 'In the valley, for thermals at launch', 'Set by the warmest layer above']
    ]
  ]
];

/* ---- map ---- */
export const LAYER: Readonly<Record<Colour, Entry>> = {
  climb: ['Core of an average thermal', `{climb ${R.sink}} sink subtracted. Best thermals: more`],
  top: ['Height the thermals reach', 'Cloud base, if lower'],
  base: ['No colour: no cumulus', `On average {height ${CHECKED.base.tooHigh}} too high`],
  stars: ['Climb, height, wind. Up to 5 stars', 'For comparing areas'],
  ridge: [
    'Slopes facing the wind',
    `Wind {height ${RIDGE.above}} up minus {climb ${RIDGE.sink}} sink. No colour: lee, too windy, stable air, night. Checked at one site`
  ],
  vertical: ['Warm colours up, brown down', 'Mean of a grid cell: convergence, terrain, wave. No single thermals'],
  speed: ['Height on the ruler', 'Amber, red: over your limit'],
  gust: ['{height 10} up', 'Exposed launches: more'],
  cape: ['Energy for storms (CAPE), J/kg', `Under ${R.stormCape}: storms rare. Over 1000: fast growth`],
  cover: ['Share of the sky covered'],
  sight: [
    `No colour: over {distance ${R.haze}}`,
    `Care under {distance ${SIGHT.care}}, no under {distance ${SIGHT.no}}. Only in GFS and RRFS`
  ]
};
export const WIND = {
  barbs: 'Points into the wind. Half feather 5 kt, full 10, flag 50',
  knots: `10 kt = {wind ${10 / KNOTS}}`,
  numbers: 'Value at that spot',
  peaks: 'Highest and lowest on the screen'
} as const;
export const LIVE = {
  what: `Dot: station. Streamer: downwind, {wind ${10 / KMH}} per gap. Dotted end: gust`,
  where: 'Near stations only. In the Alps mostly club stations'
} as const;
export const ZONES = {
  roof: ['Class and floor. Below: no clearance needed', 'Tap: view from the side'],
  ground: ['From the ground up. Clearance needed']
} as const satisfies Record<string, Entry>;
export const ZONE_KINDS = [
  ['ctl', 'Clearance needed'],
  ['radio', 'Radio or transponder needed'],
  ['nogo', 'Closed'],
  ['danger', 'Active at times', 'Times unknown, check NOTAMs'],
  ['notice', 'No restriction', 'Gliding areas, for example']
] as const;
export const RELIEF = {
  sun: 'Light: sun at that hour',
  lines: [
    [slopeLines.lift, 'Top of lift, on the slopes'],
    [slopeLines.base, 'Cloud base'],
    [slopeLines.freezing, 'Freezing level']
  ],
  stand: 'View from launch'
} as const;

/* ---- accuracy ---- */
export const ACCURACY = {
  grid: 'One 7 km cell: a whole side valley. Single slopes missing',
  clouds: 'Real cloud at airports when the forecast said:',
  against: `GFS in July, ${CHECKED.airports} US airports. Other models not compared yet`,
  base: `{height ${CHECKED.base.tooHigh}} too high on average. ${BASE_ERROR}`,
  storms: `${CHECKED.storms}. No bolt: storm still possible`,
  last: 'Sky different from the forecast: trust the sky'
} as const;
export const CLOUDY = [
  ['Clear', 33],
  ['Possible', 50],
  ['Cumulus', 57],
  ['Spreading', 73]
] as const;
export const NOT_FORECAST: readonly (readonly [IconName, ...Entry])[] = [
  ['lee', 'Rotor and lee turbulence', 'Only rule: strong wind over the back is a no'],
  ['flag', 'Real strength of the valley wind'],
  ['storm', 'Gusts from single storms'],
  ['wind', 'Dust devils, cables, other pilots']
];

/* ---- controls ---- */
export type Gesture = 'tap' | 'hold' | 'swipe' | 'pull-up' | 'pull-down' | 'move';
/** `mouse`: the text in the wide layout if it differs, null for what that layout does not have. */
export type ControlRow = readonly [sign: Gesture | IconName, text: string, mouse?: string | null];
export const CONTROLS: readonly (readonly [title: string, rows: readonly ControlRow[]])[] = [
  [
    'Time bar',
    [
      ['swipe', 'Drag hours or days. Past the edge: next day', 'Drag: hour'],
      ['tap', 'Tap the open day: whole week', 'Click the name of a day: that day'],
      ['play', 'Play the days']
    ]
  ],
  [
    'Pane',
    [
      ['pull-up', 'Pull up: whole day. Again: all pages', null],
      ['pull-down', 'Pull down: close', null],
      ['swipe', 'Swipe a picture: other hours', 'Drag a picture: other hours'],
      [
        'tap',
        'Touch the sky: height, wind, temperature, humidity',
        'Press the sky: height, wind, temperature, humidity'
      ],
      ['hold', 'Hold anything: its name', 'Rest on anything: its name']
    ]
  ],
  [
    'Map',
    [
      ['tap', 'Tap anywhere: forecast. Tap the mark again: close', 'Click anywhere: forecast'],
      ['swipe', 'Swipe the legend: next layer', 'Drag the legend: next layer']
    ]
  ],
  ['3D view', [['move', 'Drag: turn. Two fingers: move', 'Drag: turn. Right button or Shift: move']]],
  [
    'Glide and route',
    [
      ['tap', 'Tap the map: goal or turnpoint', 'Click the map: goal or turnpoint'],
      ['move', 'Drag start, goal or turnpoint. Small dot: bend a leg'],
      ['swipe', 'Drag a number sideways: change it'],
      ['edit', 'Draw a route with a finger', 'Draw a route by hand']
    ]
  ]
];
