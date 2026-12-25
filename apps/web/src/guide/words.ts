/** The texts of the guide. Those about the sky are in @av/sky (WORDS), because the readout of a touched picture uses them too. */
import { CLEARANCE, OVER_LANDING, type Limits } from '@av/pilot';
import { CHECKED, RULES as R, type Topic } from '@av/sky';
import { KMH } from '@av/sky/math';
import { slopeLines } from '@av/tokens';
import type { IconName } from '@av/tokens/icons';
import type { MainColour } from '../map/layers.ts';
import type { View } from './skies/paint.ts';

const BASE_IS_WITHIN = `within ${CHECKED.base.half} m half the time, more than ${CHECKED.base.far} m out four times in ten.`;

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
      ['spread', 'spread-out', { from: 8.5, to: 20.5, up: 3200 }]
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
  ok: ["Everything's inside your limits.", 'The landing counts too, if the app knows where it is.'],
  care: [
    "One thing isn't quite right. The sign next to the name tells you what.",
    'Wind a bit over your limit, showers about, or a storm within 30 km, for example.'
  ],
  no: ["Don't fly.", 'Storm within 15 km, launch in cloud, on the lee side, or wind way over your limit.'],
  soft: [
    "Looks fine, but something couldn't be checked.",
    'Gusts only go out three days, and for some launches nobody has recorded which way they face.'
  ],
  unknown: ['No forecast.', "You're offline, or this place or day isn't saved on your phone."]
} as const satisfies Record<string, Entry>;
export const BLANK: Entry = ['Nothing to show here yet.', "There's no data for it so far. Tap to try again."];
export const BAR = {
  hill: [
    'The hours you can fly. The higher the bar, the higher the lift.',
    'Green is inside your limits. Amber has a sign for what is over. A red line is a no. With no launch open, it follows the map.'
  ],
  turned: [
    'This day looks better than it did in the last forecast.',
    'Pointing down, it looks worse. You only see it when three or more flyable hours have changed.'
  ]
} as const satisfies Record<string, Entry>;

export type NumberId =
  | 'wind'
  | 'from'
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
      [
        'wind',
        'Wind and gusts',
        "They turn amber, then red, when they're over your limit.",
        "Models can't see small ridges. If Place shows the model's ground far below launch, expect more wind than this."
      ],
      [
        'from',
        'Wind direction',
        'The arrow flies with the wind. Green is what the launch takes.',
        'Dashed green is a guess from the shape of the slope.'
      ],
      [
        'land',
        'Landing',
        `Wind ${OVER_LANDING} m above the field. A question mark means the app has no landing for this launch.`,
        'Expect more on a sunny afternoon. Models make valley winds too weak.'
      ],
      [
        'top',
        'Top of lift',
        'Above sea level. Tap the scale to see it above launch instead.',
        'Any higher and thermals rise slower than you sink.'
      ],
      [
        'jump',
        'Wind gradient on tow',
        `Between ${R.towLow} and ${R.towHigh} m up.`,
        `Amber from ${Math.round(R.towJump * KMH)} km/h of difference.`
      ],
      [
        'climb',
        'Climb rate',
        'One arrow for each m/s.',
        `The average updraft in the core minus the ${R.sink} m/s you sink. Roughly what your vario reads.`
      ],
      ['base', 'Cloud base', 'Above sea level.', `Checked against airport reports: ${BASE_IS_WITHIN}`],
      ['freeze', 'Freezing level', 'Above sea level.', 'If there are several, the highest one.']
    ]
  ],
  [
    'In a glide',
    [
      [
        'get',
        "The glide you'll get",
        "Your wing's glide in this wind.",
        'Still-air glide, corrected for the wind at each height and any extra sink you set.'
      ],
      [
        'need',
        'The glide you need',
        "To get there with height to spare. If the flag is left of the wing, you'll make it.",
        'Distance divided by the height you can use up.'
      ],
      [
        'tight',
        'Closest to the ground',
        "The lowest you'll be on the way.",
        `The line clears ridges by ${CLEARANCE} m and goes around anything higher. It doesn't know about trees, cables or sink in the lee.`
      ]
    ]
  ],
  [
    'On a route',
    [
      [
        'flown',
        'The line',
        'One way the flight could go: up to just under the top of lift, then glide.',
        'Worked out from the lift and the wind on the way. The times at the turnpoints are arrivals.'
      ],
      [
        'along',
        'Wind on a leg',
        'Plus pushes you along, minus is a headwind.',
        "At the height you'd be flying, and already counted in the arrival time."
      ],
      [
        'group',
        'Group',
        'Three wings set off together: one at your speed, one a quarter slower, one a quarter faster.',
        'The ring is the landing if they leave 45 minutes later.'
      ]
    ]
  ],
  [
    'Comparing forecasts',
    [
      [
        'models',
        'Models',
        "One row each, with the size of its grid in km. The bold one is the one you're using.",
        'When they disagree, nobody knows yet.'
      ],
      [
        'runs',
        'Runs',
        'Older forecasts for the same day, with their age in hours.',
        'If the day keeps changing, it will probably change again.'
      ]
    ]
  ],
  [
    'In the sounding',
    [
      [
        'temperature',
        'Temperature',
        "The red line. Where it leans right, there's an inversion.",
        'The chart is skewed so that a dry thermal goes straight up.'
      ],
      [
        'dew',
        'Dew point',
        "The blue line. Where it meets the red one, there's cloud.",
        'The closer the two, the damper the air.'
      ],
      [
        'trigger',
        'Trigger temperature',
        'How warm the valley has to get before thermals reach launch.',
        'The warmest layer on the way up decides.'
      ]
    ]
  ]
];

/* ---- map ---- */
export const LAYER: Readonly<Record<MainColour, Entry>> = {
  climb: [
    "How fast you'd climb in the core of an average thermal.",
    'From how hard the sun heats the ground and how deep the mixed layer gets, minus your sink. The best thermals beat it.'
  ],
  top: [
    'How high the thermals take you.',
    "Up to where they rise slower than you sink, or to cloud base if that's lower."
  ],
  base: [
    'Only of cumulus. No colour, no cumulus.',
    `Compared with airport reports it comes out about ${CHECKED.base.tooHigh} m too high.`
  ],
  stars: [
    'Climb, height and wind in one score, up to five stars.',
    'Good for comparing areas. For a launch, go by its own mark.'
  ],
  ridge: [
    'Slopes that face the wind. No colour in the lee, or where it blows too hard to fly.',
    'Wind 50 m above the terrain, minus 1 m/s of sink. Only checked at one site so far.'
  ],
  vertical: ['Warm colours go up, brown goes down.', 'Thermals and wind pushed over the terrain, together.'],
  speed: ['Pick the height on the ruler. Amber and red are over your limit.'],
  gust: ['10 m up, for the next three days.', 'Exposed launches get more.'],
  cape: [
    'What storms feed on, also called CAPE.',
    `In J/kg. Under ${R.stormCape} storms are rare, over 1000 they build fast.`
  ],
  cover: ['How much of the sky is covered.'],
  sight: ['Few models forecast it. In the Alps only the 25 km one does.']
};
export const WIND = {
  barbs:
    'Moving lines, or barbs if you like those better. A barb points into the wind: half a feather is 5 knots, a full one 10, a flag 50.',
  numbers: 'The value at that spot, for the layer or the wind.',
  peaks: 'The highest and the lowest value on the screen.'
} as const;
export const LIVE = {
  what: 'The dot is the station, and the streamer blows downwind. Each gap is 10 km/h. The dotted end is the gust.',
  where: 'This is wind right now, so only near a station. In the Alps most of them belong to clubs.'
} as const;
export const ZONES = {
  roof: ['Class and floor. Stay below it and you need no clearance.', 'Tap it to see the airspace from the side.'],
  ground: ['Starts at the ground. You need clearance to fly here.']
} as const satisfies Record<string, Entry>;
export const ZONE_KINDS = [
  ['ctl', 'Controlled. You need clearance.'],
  ['radio', 'You need a radio or a transponder.'],
  ['nogo', 'Closed.'],
  ['danger', 'Might be active.', "The data doesn't say when, so check the NOTAMs."],
  ['notice', 'Good to know, but no restriction.', 'A gliding area, for example.']
] as const;
export const RELIEF = {
  sun: 'The light shows which slopes are in the sun at that hour.',
  lines: [
    [slopeLines.lift, 'Orange on the slopes: top of lift.'],
    [slopeLines.base, 'Grey: cloud base.'],
    [slopeLines.freezing, 'Blue: freezing level.']
  ],
  stand: 'The view from launch.'
} as const;

/* ---- accuracy ---- */
export const ACCURACY = {
  grid: 'One cell of a 7 km grid is as wide as a side valley, so the model has never heard of your slope.',
  clouds: 'How often airports really had cloud when the forecast said:',
  against: `From GFS in July, compared with ${CHECKED.airports} airports in the US. The other models haven't been compared yet.`,
  base: `About ${CHECKED.base.tooHigh} m too high on average, ${BASE_IS_WITHIN}`,
  storms: `${CHECKED.storms} So no bolt doesn't mean no storm.`,
  last: 'If the sky looks different from the forecast, believe the sky.'
} as const;
export const CLOUDY = [
  ['Clear', 33],
  ['Possible', 50],
  ['Cumulus', 57],
  ['Spreading', 73]
] as const;
export const NOT_FORECAST: readonly (readonly [IconName, ...Entry])[] = [
  ['lee', 'Rotor and lee turbulence.', "There's only one simple rule: strong wind over the back is a no."],
  ['flag', 'How strong the valley wind really gets.'],
  ['storm', 'Gusts from a single storm.'],
  ['wind', 'Dust devils, cables and other pilots.']
];

/* ---- controls ---- */
export type Gesture = 'tap' | 'hold' | 'swipe' | 'pull-up' | 'pull-down' | 'move';
export type ControlRow = readonly [sign: Gesture | IconName, text: string];
export const CONTROLS: readonly (readonly [title: string, rows: readonly ControlRow[]])[] = [
  [
    'Time bar',
    [
      ['swipe', 'Drag the hours, or the days underneath. Keep going at the edge for the next day.'],
      ['tap', 'Tap the open day to see the whole week.'],
      ['play', 'Play the day.']
    ]
  ],
  [
    'Pane',
    [
      ['pull-up', 'Pull up for the whole day. Pull again for all pages.'],
      ['pull-down', 'Pull down to close.'],
      ['swipe', 'Swipe across a picture to move through the day.'],
      ['tap', 'Touch the sky to read height, wind, temperature and humidity.'],
      ['hold', "Hold anything you don't recognise."]
    ]
  ],
  [
    'Map',
    [
      ['tap', 'Tap anywhere for a forecast. Tap the mark again to close it.'],
      ['swipe', 'Swipe the legend to switch layers.']
    ]
  ],
  [
    'Glide and route',
    [
      ['tap', 'Tap the map to set the goal or add a turnpoint.'],
      ['move', 'Drag the start, the goal or a turnpoint. Pull a small dot to bend a leg.'],
      ['swipe', 'Drag a number sideways to change it.'],
      ['edit', 'Draw a route with your finger.']
    ]
  ]
];
