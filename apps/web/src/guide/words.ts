/** The texts of the guide. Those about the sky are in @av/sky (WORDS), because the readout of a touched picture uses them too. */
import type { Limits } from '@av/pilot';
import type { Topic } from '@av/sky';
import { slopeLines } from '@av/tokens';
import type { IconName } from '@av/tokens/icons';
import type { LayerId } from '../core/state.ts';
import type { View } from './skies/paint.ts';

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
export const RARE: Readonly<Record<string, string>> = {
  'freezing-rain': 'Freezing rain',
  sleet: 'Sleet',
  'snow-showers': 'Snow showers',
  'dry-lightning': 'Dry lightning',
  haze: 'Haze',
  'high-cloud': 'High cloud',
  'high-pressure': 'High pressure',
  outflow: 'Storm outflow',
  'far-ahead': 'Outlook',
  'no-levels': 'No upper-air data',
  'levels-from-noon': 'Upper-air data from noon',
  'no-cloud-data': 'No cloud data',
  'no-wind': 'No wind data',
  'above-the-paper': 'Lift above the picture',
  storming: 'Storm-force wind'
};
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

/* ---- map ---- */
/** What a sign means, and how that is known. */
export type Entry = readonly [text: string, how?: string];
export const CALLS = {
  ok: ['Every check is within your limits.'],
  care: [
    'A check needs attention. The sign beside the name shows which.',
    'For example wind just over your limit, showers, or a storm within 30 km.'
  ],
  no: [
    'Do not fly.',
    'Dark, rain, a storm within 15 km, cloud at launch, lee side, or wind far over your limit at launch, above it or at the landing.'
  ],
  soft: [
    'Dashed: a check was not possible.',
    'For example gusts after the third day, or a slope without a known wind direction.'
  ],
  unknown: ['No data.', 'For example without a signal, for a place or a day that is not saved.'],
  pin: ['A tap on the map opens the forecast of any place.']
} as const satisfies Record<string, Entry>;
export const BLANK: Entry = [
  'Hatching with a crossed cloud: not available yet.',
  'It appears once there is a source for it. A tap asks again.'
];
export const BAR = {
  hill: [
    'Hours you can fly. A higher bar is higher lift.',
    'Amber hours have the sign of the value over your limit. A red line is a no.'
  ],
  turned: [
    'The day improved since the previous forecast.',
    'Pointing down it got worse. Shown from a change of three flyable hours.'
  ]
} as const satisfies Record<string, Entry>;
export const LAYER: Readonly<Partial<Record<LayerId, Entry>>> = {
  climb: [
    'Mean climb rate in the core of a thermal, minus the sink rate of the glider.',
    'From the heating of the ground and the depth of the mixed layer. The best thermals are stronger.'
  ],
  top: [
    'Height of the thermals.',
    'Where they no longer rise faster than the glider sinks, or cloud base if it is lower.'
  ],
  base: [
    'Height of the cumulus base. Without colour there are no cumulus.',
    '240 m too high on average compared with airports.'
  ],
  stars: [
    'Climb rate, height and wind combined, 0 to 4 stars.',
    'For comparing places. The verdict of a launch counts.'
  ],
  ridge: [
    'Lift on slopes that face the wind. Without colour where the wind is too strong to fly.',
    'Wind 50 m above the terrain, minus 1 m/s sink rate. Verified at one site only.'
  ],
  vertical: ['Warm colours are rising air, brown is sinking air.', 'Thermals and the flow over the terrain.'],
  speed: ['Wind at the height on the ruler. Amber and red are over your limit.', 'The colours follow your limits.'],
  gust: [
    'Gusts near the ground.',
    '10 m above the ground of the model, for three days. Exposed launches get stronger gusts.'
  ],
  cape: ['Energy for storms (CAPE).', 'In J/kg. Below 400 storms are rare, above 1000 they grow fast.'],
  cover: ['Share of the sky with cloud.', 'One in three hours forecast as clear had cloud.'],
  sight: ['Visibility.', 'Only some models have it, in the Alps the 25 km model.']
};
export const WIND = {
  barbs:
    'Moving lines, or barbs that point to where the wind comes from. The free end is at the place. Half a feather is 5 knots, a full one 10, a flag 50.',
  numbers: 'Values of the layer or of the wind.',
  peaks: 'The highest and the lowest value in view.'
} as const;
export const LIVE = {
  what: 'The dot is the station, the streamer points downwind. Each gap is 10 km/h, and the dotted end is the gust.',
  where: 'Only for the present, near a station. In the Alps most stations belong to clubs.'
} as const;
export const ZONES = {
  roof: [
    'Class and lower limit. Below the line in the picture no clearance is needed.',
    'A tap opens the zone from the side.'
  ],
  ground: ['This zone starts at the ground. A clearance is needed to fly here.']
} as const satisfies Record<string, Entry>;
export const ZONE_KINDS = [
  ['ctl', 'Controlled. Clearance needed.'],
  ['radio', 'Radio or transponder needed.'],
  ['nogo', 'Closed.'],
  ['danger', 'May be active.', 'The data does not say when. Check the NOTAMs.'],
  ['notice', 'Information, no restriction.', 'For example a gliding area.']
] as const;
export const RELIEF = {
  sun: 'The light shows which slopes are in the sun at that hour.',
  lines: [
    [slopeLines.lift, 'Orange line on the slopes: top of the lift.'],
    [slopeLines.base, 'Grey line: cloud base.'],
    [slopeLines.freezing, 'Blue line: freezing level.']
  ],
  stand: 'The view from launch.'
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
  | 'temperature'
  | 'dew'
  | 'trigger';
type Row = readonly [id: NumberId, name: string, text: string, how: string];
export const NUMBERS: readonly (readonly [title: string, rows: readonly Row[]])[] = [
  [
    'At a launch',
    [
      [
        'wind',
        'Wind and gusts',
        'at launch height. Amber or red over your limit.',
        'A 7 km grid does not have the shape of a ridge. If the ground of the model is much lower than the launch (see Place), the wind is stronger than forecast.'
      ],
      [
        'land',
        'Landing',
        'wind at the landing.',
        'Valley winds are too weak in the model, most of all in the afternoon.'
      ],
      [
        'top',
        'Top',
        'of the lift, above the sea. A tap on the scale shows heights above launch.',
        'Where thermals no longer rise faster than the glider sinks.'
      ],
      ['jump', 'Wind change', 'between 50 and 300 m above a tow field.', 'Amber from 14 km/h.'],
      [
        'climb',
        'Climb rate',
        'one arrow for each m/s.',
        'The mean value of the vario in the core, minus 1.2 m/s sink rate.'
      ],
      [
        'base',
        'Cloud base',
        'above the sea.',
        'Within 380 m of the airport reports in half of the cases, more than 500 m off in four of ten.'
      ],
      ['freeze', 'Freezing level', 'above the sea.', 'The highest level where the temperature passes 0 °C.']
    ]
  ],
  [
    'In a glide',
    [
      [
        'get',
        'Available glide ratio',
        'in this wind.',
        'The glide ratio of the wing in still air, corrected for extra sink and for the wind at every height on the way.'
      ],
      [
        'need',
        'Needed glide ratio',
        'to reach the goal at the chosen height. Left of the wing it is enough.',
        'Distance divided by the usable height.'
      ],
      [
        'tight',
        'Least height above the ground',
        'on the way.',
        'The path keeps 50 m above ridges and leads around higher ground. Trees, cables and sink in the lee are not included.'
      ]
    ]
  ],
  [
    'In the sounding',
    [
      [
        'temperature',
        'Temperature',
        'red. It bends to the right in an inversion.',
        'The axis is tilted so that a rising dry thermal is a vertical line.'
      ],
      [
        'dew',
        'Dew point',
        'blue. There is cloud where it meets the red line.',
        'The closer the lines, the more humid the air.'
      ],
      [
        'trigger',
        'Trigger temperature',
        'in the valley for thermals that reach launch.',
        'From the warmest layer the thermal has to pass.'
      ]
    ]
  ]
];

/* ---- accuracy ---- */
export const ACCURACY = {
  grid: 'A cell of a 7 km grid is as wide as a side valley. The model has the large-scale flow and not the detail of a slope.',
  against: 'Compared with 220 airports in the United States.',
  base: '240 m too high on average. Within 380 m in half of the cases, more than 500 m off in four of ten.',
  storms:
    'One forecast storm in five has lightning nearby. One storm area in three is not forecast, so no bolt does not mean no storm.',
  last: 'If the sky differs from the forecast, go by the sky.'
} as const;
export const CLOUDY = [
  ['Clear', 33],
  ['Possible', 50],
  ['Cumulus', 57],
  ['Spreading', 73]
] as const;
export const NOT_FORECAST: readonly (readonly [IconName, ...Entry])[] = [
  ['lee', 'Rotors and lee turbulence.', 'Only a rule covers them: strong wind over the ridge from behind is a no.'],
  ['flag', 'The full strength of valley winds.'],
  ['storm', 'Gusts from a single storm cloud.'],
  ['gust', 'Dust devils, cables and other pilots.']
];

/* ---- controls ---- */
export const CONTROLS: readonly (readonly [title: string, rows: readonly (readonly [IconName, string])[]])[] = [
  [
    'Time bar',
    [
      ['swap', 'Drag the hours, or the days below them. At the edge the days continue.'],
      ['chart', 'Tap the open day for the week.'],
      ['play', 'Play the day.']
    ]
  ],
  [
    'Pane',
    [
      ['up', 'Pull up for the day, and further for every page.'],
      ['down', 'Pull down to close.'],
      ['sock', 'Swipe sideways on a picture to change the time.'],
      ['phone', 'Touch the sky for height, wind, temperature and humidity. Hold for an explanation.']
    ]
  ],
  [
    'Map',
    [
      ['pin', 'Tap for the forecast of a place. Tap its mark to close it.'],
      ['layers', 'Swipe the legend for the next layer.'],
      ['slope', 'In a glide, drag the start or the goal. Drag a number sideways to change it.']
    ]
  ],
  ['Everywhere', [['words', 'Hold a symbol for its name.']]]
];
