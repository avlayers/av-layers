/**
 * What pilots decide with the app, and the taps that lead to each answer, by the gates of docs/pilots.md. The test makes the taps and writes
 * docs/journeys.md from them.
 */
import { xy } from '@av/pilot';
import { S } from '@av/state';

/** What the pilot reads on the screen, and its text or its name for screen readers. */
type Answer = readonly [what: string, where: RegExp];
export interface Step {
  /** The name of a button, or the gesture in words. */
  readonly says: string;
  /** The command that the gesture runs, a link that it opens, or what a slider sets. */
  readonly runs?: string | (() => void);
  readonly answer: Answer | null;
}
/** The questions of a gate, with the steps to each answer. */
type Gate = Readonly<Record<string, readonly Step[]>>;

const at = (lat: number, lon: number): string => xy(lat, lon).join();
/** Presses the button with this name. */
const press = (says: string, ...answer: Answer | []): Step => ({ says, answer: answer.length ? answer : null });
/** A gesture on the map or on the time bar. */
const move = (says: string, runs: Step['runs'], ...answer: Answer | []): Step => ({ ...press(says, ...answer), runs });
/** Reads the first screen. */
const look = (...answer: Answer): Step => ({ says: '', runs: '', answer });

const ELFER = move(
  'Elfer on the map',
  'pin:elfer',
  'Verdict, wind and gusts at the launch, lift, cloud',
  /^Elfer: In limits/
);
/** In the valley below the launch. */
const LANDING = '195912,129480';
const DRAW = [
  press('Route planner'),
  move('Start on the map', `tap:${at(47.0986, 11.3243)}`),
  move(
    'Turnpoint on the map',
    `tap:${at(47.145, 11.36)}`,
    'Side view, time at every turnpoint, reasons on the line',
    /^Turnpoint 1, /
  ),
  move('Turnpoint on the map', `tap:${at(47.18, 11.3)}`)
];

/** A launch below the airspace of an airport. */
const UNDER_AIRSPACE = at(47.9651, 11.7713);

/** Every pane and every page of the app is needed for at least one of these questions. */
export const JOURNEYS: Readonly<Record<string, Gate>> = {
  Outlook: {
    'Which day is good here?': [
      look(
        'Seven curves: height of the lift, colour of the climb, red line for wind over the limit',
        /^Saturday 15: In limits/
      ),
      press('Saturday 15', 'The map and the launches at the same hour of that day', /^Seegrube, In limits, /)
    ],
    'Which launch on which day?': [
      press('Launches', 'Launches in view, the best first', /^Seegrube, In limits/),
      press('7 days', 'Seven days of every launch', /^Seegrube, Saturday: /)
    ],
    'Where is it good on that day?': [
      press('Saturday 15'),
      press('Launches', 'Launches in view, the best first, with the hours of that day', /^Seegrube, In limits/),
      press('Seegrube', 'Verdict, wind and gusts at the launch, lift, cloud', /^Seegrube: /)
    ],
    'Where is the lift, and how strong is it?': [
      look('Top of the lift in colour, with convergence lines and wind', /^Top of lift, /),
      move('Swipe over the legend', 'next-layer:1', 'Climb rate in colour', /^Thermals, /)
    ],
    'Which of three days is better here?': [
      ELFER,
      press('Charts'),
      press('3 days', 'Three days side by side, on one scale', /^Elfer, three days\. Thursday, 13:00/)
    ],
    'Did the forecast change?': [
      ELFER,
      press('Charts'),
      press('Previous model runs', 'The day in the last five runs', /^Run of Wed 08:00, /)
    ],
    'Do the models agree?': [
      ELFER,
      press('Charts'),
      press('Models', 'The day in each model, with lift and gusts in one chart', /^Gusts in each forecast/)
    ]
  },
  'Viable and safe': {
    'Can I launch now?': [ELFER],
    'Why not?': [
      press('Friday 14'),
      move('Elfer on the map', 'pin:elfer', 'The reason beside the verdict', /^Elfer, No-go, Wind over limit/)
    ],
    'What does this sign mean?': [
      ELFER,
      press('Charts'),
      press('Symbols', 'Every line and sign of the windgram, with examples', /^Strongest climb$/)
    ],
    'From when until when?': [ELFER, look('Hours in limits of every day', /^Thursday 13: In limits 10–19/)],
    'How strong is the wind higher up?': [
      move('Altitude column to 3,000 m', () => void Object.assign(S.map, { height: { kind: 'sea', metres: 3000 } })),
      press('Layers'),
      press('Values on the map', 'Speed at places all over the map', /^Values on the map/)
    ]
  },
  'Character and site': {
    'How does the day develop?': [
      ELFER,
      press('Charts', 'Climb, wind and cloud for every hour and height', /^Elfer, the day\. Thursday, 13:00/),
      move('Hours to 15', 'later:2', 'The values of that hour, and the map at it', /^Elfer, the day\. Thursday, 15:00/)
    ],
    'What is the air like at that height and hour?': [
      ELFER,
      press('Charts'),
      move(
        'Hour and height on the windgram',
        () => void Object.assign(S, { t: S.t + 2, probe: 2600 }),
        'Height, wind, temperature, dew point and climb, also after the touch',
        /^Values at 15:00$/
      )
    ],
    'What are the numbers of an hour?': [
      ELFER,
      press('Charts'),
      press('Meteogram', 'Climb, wind, gusts, cloud, rain and temperature by the hour', /^Meteogram at 13:00: /)
    ],
    'Is there an inversion?': [
      ELFER,
      press('Charts'),
      press('Sounding', 'Temperature and dew point by height', /^Sounding for Elfer/)
    ],
    'Launch and landing at the same hour?': [
      ELFER,
      move('Landing field on the map', `here:${LANDING}`, 'Wind and gusts at the landing', /^Neder-Gemoch: /),
      move('Elfer on the map', 'pin:elfer', 'The launch at the same hour', /^Elfer: In limits/)
    ],
    'Where is that launch, and how do I get there?': [
      press('Search', 'The nearest launches, and all others by name', /^Launch, town or coordinates$/),
      press('Seegrube'),
      press('Charts'),
      press(
        'Info',
        'Directions, height, launch sectors, sunset',
        /^Launch: Directions to the launch|^Directions to the launch/
      )
    ]
  },
  'Tactical plan': {
    'How far does the glide reach?': [
      ELFER,
      press('Glide', 'The range on the map, with arrival heights', /^Start altitude$/),
      move(
        'Landing field on the map',
        `tap:${LANDING}`,
        'Arrival height and the terrain below the path',
        /^Glide profile: /
      )
    ],
    'Thermals over the range?': [
      ELFER,
      press('Glide'),
      move(
        'Swipe over the legend',
        'next-layer:1',
        'The layer around the range, and its scale; inside it the arrival colours',
        /^Thermals, /
      )
    ],
    'Cloud base over the range?': [
      ELFER,
      press('Glide'),
      press('Layers', 'The range stays on the map', /^Cloud base$/),
      press('Cloud base'),
      press('Back', 'The glide as it was; the new layer around it', /^Start altitude$/)
    ],
    'Which line, and when am I where?': [
      ...DRAW,
      press('Play', 'The wing flies the route, with time, height, wind and climb at every place', /^Stop$/)
    ],
    'How is the air where I will be?': [
      ...DRAW,
      move(
        'Along the side view',
        () => void Object.assign(S.route, { along: 4000 }),
        'Height, wind and climb at that point and time',
        /^Position$/
      ),
      press('Forecast here', 'The forecast of the place at the time of arrival', /^Windgram: /),
      press('Sounding'),
      press('Back', 'The route as it was', /^Route profile/)
    ],
    'Which of my routes works today?': [
      press('Route planner'),
      press('Saved routes', 'Every saved route with its length and its verdict', /^Stubai and back, 24\.6 km/),
      press('Stubai and back')
    ],
    'How far can I fly cross-country today?': [
      press('Layers'),
      press('XC reach', 'Reachable XC distance in colour, with task and wing options', /^Task shape$/)
    ],
    'Which XC task works from here?': [
      press('Route planner'),
      press('XC tasks', 'Suggested FAI, flat, out & return and open tasks', /^FAI triangle, /),
      press('FAI triangle', 'Route profile and per-leg times on the map', /^Route profile/)
    ],
    'Is there wave above the route?': [
      ...DRAW,
      press('Legs'),
      press('Wave', 'Rising and sinking air across the ridges up to 6,000 m', /^Mountain wave along the wind/)
    ],
    'How high may I fly here?': [
      move('Launch near an airport', `here:${UNDER_AIRSPACE}`),
      press('Charts', 'Floor of the airspace as a line over the lift', /^Aying, the day/),
      press('Munich TMA', 'Floor and ceiling over the terrain', /^Airspace cross-section$/)
    ],
    'Is there airspace on the way?': [
      ...DRAW,
      press('Airspace', 'Airspace on the map and in the side view', /^Route profile/)
    ],
    'Which hill is this, and does it glide out?': [
      move('Long press or right click on the map', `here:${at(47.09, 11.19)}`, 'Forecast of any place', /: /),
      press('Glide', 'The range from there', /^Start altitude$/)
    ],
    'Where are the ridges and the lee?': [
      ELFER,
      press('3D view', 'Slopes, wind, lift, cloud and airspace from the side', /^North up$/),
      press('View from launch')
    ]
  },
  'Reality, share and fly': {
    'How does the group get it?': [
      ELFER,
      press('Share', 'A link with place, hour and limits in words, and the place in a maps app', /^Link$/)
    ],
    'What does somebody see who gets my link?': [
      move(
        'Link in a chat',
        '?site=47.09860,11.32430&sent=2026-08-13T06:00:00Z',
        'Verdict, picture, hours and limits, before the map loads, and the launch in a maps app',
        /^Elfer/
      ),
      press('Open the map', 'The launch on the map', /^Elfer: In limits/)
    ],
    'What works without signal?': [
      press('Settings'),
      press('Offline areas', 'Saved areas with their age and size', /^Stubai$/),
      press('Add area', 'The section of the map to save, and its size', /MB$/)
    ],
    'How does the task get on my instrument?': [
      ...DRAW,
      press('Legs'),
      press('Export', 'QR code for XCTrack, files for all others', /^QR code for XCTrack/)
    ],
    'Where does the driver meet me?': [
      ...DRAW,
      press('Share'),
      press('Pickup', 'Landing, time and directions', /^Directions in /)
    ]
  }
};
