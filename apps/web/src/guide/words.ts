/** The words of the guide. What a thing in the sky means stands in @av/sky (WORDS), so the guide and a finger on the picture say the same. */
import type { Limits, Topic } from '@av/sky';
import type { IconName } from '@av/tokens/icons';
import type { LayerId } from '../core/state.ts';
import type { View } from './skies/paint.ts';

/* ---- sky: each thing with the example that shows it best ---- */
const WINDY: Limits = { wind: 7, gust: 11, land: 5 };
const VALLEY = Array.from({ length: 15 }, (_, i) => Math.max(0, 8.4 * Math.sin(((i - 4) / 10) * Math.PI)));
const CALM: Limits = { wind: 40, gust: 50, land: 40 };
export type Thing = readonly [topic: Topic, sky: string, view: View];
export const THINGS: readonly (readonly [title: string, things: readonly Thing[]])[] = [
  [
    'Lift',
    [
      ['lift', 'spring-thermic', { from: 8.5, to: 20.5, up: 3000 }],
      ['shear', 'shear-no-lift', { from: 8.5, to: 20.5, up: 3000, limits: CALM }],
      ['heap', 'cumulus-streets', { from: 8.5, to: 20.5, up: 3200 }],
      ['spread', 'spread-out', { from: 8.5, to: 20.5, up: 3200 }]
    ]
  ],
  [
    'What stops it',
    [
      ['lid', 'inversion-cap', { from: 7.5, to: 20.5, up: 2600 }],
      ['cold', 'stable-winter', { from: 5.5, to: 14.5, up: 1500 }],
      ['deck', 'stratus-overcast', { from: 6.5, to: 20.5, up: 3000 }],
      ['veil', 'high-cloud', { up: 3400 }],
      ['sink', 'high-pressure', { up: 3400 }],
      ['haze', 'haze', { up: 2600 }]
    ]
  ],
  [
    'What ends the day',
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
    'Wet and cold',
    [
      ['rain', 'annecy', { up: 3400 }],
      ['snow', 'snow-showers', { up: 2800 }],
      ['sleet', 'sleet', { up: 2400 }],
      ['glaze', 'freezing-rain', { up: 2600 }],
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
      ['wave', 'mountain-wave', { from: 7.5, to: 19.5, up: 6200, limits: { wind: 60, gust: 70, land: 60 } }]
    ]
  ],
  [
    'Honest gaps',
    [
      ['missing', 'levels-from-noon', { up: 3400 }],
      ['outlook', 'far-ahead', { up: 3400, pale: true }]
    ]
  ]
];

/* ---- whole days ---- */
export const RARE: Readonly<Record<string, string>> = {
  'freezing-rain': 'Freezing rain',
  sleet: 'Sleet',
  'snow-showers': 'Snow showers',
  'dry-lightning': 'Dry lightning',
  haze: 'Haze',
  'high-cloud': 'High cloud',
  'high-pressure': 'High pressure',
  outflow: 'Storm outflow',
  'far-ahead': 'Far ahead',
  'no-levels': 'No upper air',
  'levels-from-noon': 'Upper air from noon',
  'no-cloud-data': 'No cloud data',
  'no-wind': 'No wind data',
  'above-the-paper': 'Lift above the paper',
  storming: 'Wind over every limit'
};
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

/* ---- lines of a page: a sign, what it says, and how that is known ---- */
export type Said = readonly [text: string, how?: string];
export const CALLS = {
  ok: ['Every check is inside your own limits.'],
  care: [
    'One of them is over. The sign beside the name says which.',
    'A storm within 30 km counts, and air that can grow one.'
  ],
  no: [
    'No.',
    'Dark, rain, a storm within 15 km, cloud on launch, lee side, or wind far over your limit: on launch, above it or on the landing.'
  ],
  soft: ['Dashed: something could not be checked.', 'Gusts after the third day, or a slope nobody has described.'],
  unknown: ['Not known.', 'No signal, and this place or this day was not saved.'],
  pin: ['Tap anywhere on the map for the same forecast as at a launch.']
} as const satisfies Record<string, Said>;
export const BLANK: Said = [
  'A hatched spot with a crossed cloud: nobody serves this here yet.',
  'It fills by itself once somebody does. Tap it to ask again.'
];
export const BAR = {
  hill: [
    'A hill: hours you can fly. The higher the hill, the higher the lift.',
    'Amber hours carry the sign of what is over your limit. A red line: no.'
  ],
  turned: [
    'This day got better since the forecast before.',
    'Pointing down: worse. At least three hours of flying gained or lost.'
  ]
} as const satisfies Record<string, Said>;
export const LAYER: Readonly<Partial<Record<LayerId, Said>>> = {
  climb: [
    'How fast you climb in a thermal, after your own sink.',
    'Heating of the ground and depth of the mixed air. The average core; the best ones climb faster.'
  ],
  top: [
    'How high thermals carry you.',
    'Where the air rises no faster than you sink, or the cloud base if that is lower.'
  ],
  base: ['Where cumulus starts. No colour: no cumulus.', 'Comes out 240 m too high on average against airports.'],
  stars: [
    'Lift, height and wind in one mark, from none to four.',
    'For choosing a place. Launching is up to the call.'
  ],
  ridge: [
    'Wind pushed up by a slope that faces it. No colour where nobody could fly in that wind.',
    'Wind 50 m over real ground, less 1 m/s that a glider sinks. Measured in one place only, so take it with care.'
  ],
  vertical: ['Warm colours rise, brown sinks.', 'Thermals and the flow over the ground together.'],
  speed: [
    'How strong the wind is at the height on the ruler. Amber and red are over your limit.',
    'Your own limits set the colours, so the map looks different for a student.'
  ],
  gust: [
    'How strong gusts get near the ground.',
    'For 10 m above the ground of the forecast, for three days. On an exposed launch expect more.'
  ],
  cape: [
    'What a storm would have to feed on.',
    'In joule per kilogram. Under 400 rarely matters, over 1000 a storm grows fast.'
  ],
  cover: ['How much of the sky is cloud.', 'When the forecast says blue there is still cloud one time in three.'],
  sight: ['How far you can see.', 'Only some forecasts have it. In the Alps the 25 km one.']
};
export const WIND = {
  barbs:
    'Flowing lines, or barbs that point to where the wind comes from. The free end is the exact place. Half a feather is 5 knots, a full one 10, a flag 50.',
  numbers: 'Numbers on the map, for the colour or for the wind.',
  peaks: 'The highest and the lowest value you can see right now.'
} as const;
export const LIVE = {
  what: 'A dot where the station stands, its tail blowing downwind. One gap for every 10 km/h, the dotted end is the gust.',
  where: 'Only for now, and only where somebody measures. In the Alps those are mostly club stations.'
} as const;
export const ZONES = {
  roof: [
    'Class and floor. Up to this line in the day picture you may climb without asking.',
    'Tap it to see the zone from the side.'
  ],
  ground: ['This one starts at the ground: ask before you fly here.']
} as const satisfies Record<string, Said>;
export const ZONE_KINDS = [
  ['ctl', 'Controlled. Permission needed.'],
  ['radio', 'Radio or transponder needed.'],
  ['nogo', 'Closed.'],
  ['danger', 'May be active.', 'Look it up: whether a zone is active right now is not in the data.'],
  ['notice', 'Worth knowing, no limit.', 'A gliding area, for example.']
] as const;
export const RELIEF = {
  sun: 'The sun stands where it stands at that hour, so you see which slopes it is on.',
  lines: [
    ['#e8591f', 'Orange line on the slopes: as high as you can climb.'],
    ['#5c6d83', 'Grey line: cloud base.'],
    ['#1f62a8', 'Blue line: freezing height.']
  ],
  stand: 'Stand on launch and look around.'
} as const;

/* ---- numbers ---- */
export type NumberId =
  | 'wind'
  | 'land'
  | 'top'
  | 'jump'
  | 'climb'
  | 'base'
  | 'freeze'
  | 'get'
  | 'need'
  | 'tight'
  | 'red'
  | 'blue'
  | 'trigger';
type Row = readonly [id: NumberId, name: string, text: string, how: string];
export const NUMBERS: readonly (readonly [title: string, rows: readonly Row[]])[] = [
  [
    'At a launch',
    [
      [
        'wind',
        'Wind and gust',
        'on launch height. Amber or red when over your limit.',
        'A smooth 7 km grid does not know your ridge. If the ground in the forecast is much lower than your launch (see Place), expect more wind than it says.'
      ],
      [
        'land',
        'Landing',
        'wind on the field below.',
        'Valley winds are too narrow for the grid and come out too weak in the afternoon.'
      ],
      [
        'top',
        'Top',
        'of the lift, above the sea. Tap the scale for heights above launch.',
        'Where the air still rises as fast as you sink.'
      ],
      ['jump', 'Wind jump', 'over a tow field, between 50 and 300 m.', 'Amber from 14 km/h: the line has to cross it.'],
      [
        'climb',
        'Climb',
        'one arrow for each metre per second.',
        'What the vario shows on average in the core, with 1.2 m/s of your own sink taken off.'
      ],
      [
        'base',
        'Cloud base',
        'above the sea.',
        'Half of all forecasts are within 380 m of what airports saw, four in ten are off by more than 500 m.'
      ],
      ['freeze', 'Freezing height', 'gloves above it.', 'The highest place where the air passes 0 °C.']
    ]
  ],
  [
    'In the glide',
    [
      [
        'get',
        'What you get',
        'metres forward for every metre down, in this wind.',
        'Your wing’s still-air glide at your speed, less extra sink, with the wind at each height on the way.'
      ],
      [
        'need',
        'What you need',
        'to arrive with your spare height. Left of the wing: you arrive.',
        'Distance along the ground divided by the height you may use.'
      ],
      [
        'tight',
        'Tightest spot',
        'the least height above ground on the way.',
        'The path keeps 50 m over ridges and goes round what it cannot cross. Trees, cables and lee sink are not in it.'
      ]
    ]
  ],
  [
    'In the sounding',
    [
      [
        'red',
        'Red',
        'air temperature. Bends to the right where a lid is.',
        'Drawn leaning, so that rising dry air goes straight up.'
      ],
      ['blue', 'Blue', 'dew point. Cloud where it meets the red.', 'The closer the lines, the damper the air.'],
      [
        'trigger',
        'Trigger',
        'how warm the valley must get before thermals reach launch.',
        'From the warmest point the bubble has to pass.'
      ]
    ]
  ]
];

/* ---- trust ---- */
export const TRUST = {
  grid: 'One square of a 7 km grid is as wide as a whole side valley. It sees the big air well and your slope hardly at all.',
  against: 'Against 220 airports in the United States.',
  base: '240 m too high on average. Half of the time within 380 m, four times in ten off by more than 500 m.',
  storms:
    'One bolt in five has lightning close by. One storm area in three gets no bolt at all. No bolt is not a promise.',
  last: 'If the sky and the forecast disagree, believe the sky.'
} as const;
export const CLOUDY = [
  ['Blue', 33],
  ['Maybe', 50],
  ['Cumulus', 57],
  ['Spreads out', 73]
] as const;
export const UNSEEN: readonly (readonly [IconName, ...Said])[] = [
  ['lee', 'Rotor and lee turbulence.', 'You only get the rule: strong wind over the ridge from behind is red.'],
  ['flag', 'Valley wind at its real strength.'],
  ['storm', 'The gust from one storm cloud.'],
  ['gust', 'Dust devils, cables, other pilots.']
];

/* ---- hands ---- */
export const HANDS: readonly (readonly [title: string, rows: readonly (readonly [IconName, string])[]])[] = [
  [
    'The bar of time',
    [
      ['swap', 'Drag the hours, or drag the days under them. Keep pulling at the edge and the days roll on.'],
      ['chart', 'Tap the open day for the whole week.'],
      ['play', 'Play the day.']
    ]
  ],
  [
    'The pane',
    [
      ['up', 'Pull it up: this hour, then the day, then everything on the full screen. Flick to skip.'],
      ['down', 'Pull it down to put it away.'],
      ['sock', 'Swipe sideways on the picture to turn the clock.'],
      ['phone', 'Touch the sky to read height, wind, temperature and humidity there. Hold still to learn what it is.']
    ]
  ],
  [
    'The map',
    [
      ['pin', 'Tap anywhere for the forecast there. Tap the mark again to let go.'],
      ['layers', 'Swipe the colour key for the next layer.'],
      ['slope', 'In the glide, drag the start or the goal. Drag a number sideways to change it.']
    ]
  ],
  ['Everywhere', [['words', 'Hold any sign to read its name.']]]
];
