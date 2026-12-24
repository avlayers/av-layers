/** Joins hours into things that last: this lid from 6 to 11, that front at 14. Pictures and words both work from things. */
import type { Hour } from '../hour.ts';
import { read, type Air, type Band, type Deck } from '../read/index.ts';
import { arrivals } from './arrivals.ts';
import { follow, type Follow } from './follow.ts';
import type { Day, Kind } from './model.ts';

export type { Day, Kind, Thing } from './model.ts';

/** However far apart, there is only one of these at a time. */
const ANYWHERE = 9e9;
const heapOf = (air: Air, tower: boolean): Band[] =>
  air.heap && (air.heap.kind === 'tower') === tower ? [air.heap] : [];
const falling = (kind: 'rain' | 'sleet' | 'snow' | 'glaze'): readonly [Kind, Follow] => [
  kind,
  {
    bands: ({ wet, hour }) => (wet?.kind === kind ? [{ lo: hour.ground, hi: wet.from, k: wet.rate }] : []),
    fact: (_, { wet }) => ({ melts: wet?.melts ?? 0 }),
    reach: ANYWHERE
  }
];
/** What is followed through the day, and how. */
const FOLLOWED: readonly (readonly [Kind, Follow])[] = [
  [
    'veil',
    {
      bands: ({ veil, hour }) => (veil > 0.3 ? [{ lo: hour.bands.mid, hi: hour.bands.mid + 2000, k: veil }] : [])
    }
  ],
  ['sink', { bands: ({ sink }) => sink, reach: 1500 }],
  ['wave', { bands: ({ wave }) => wave, reach: 1500 }],
  [
    'lid',
    {
      bands: ({ lids }) => lids,
      fact: (_, { lids }) => ({ gain: Math.max(...lids.map(({ gain }) => gain)) }),
      reach: 180
    }
  ],
  [
    'lift',
    {
      bands: ({ lift, hour }) => (lift ? [{ lo: hour.ground, hi: lift.top, k: lift.climb }] : []),
      fact: (_, { lift }) => ({ blue: !!lift?.blue, torn: !!lift?.torn })
    }
  ],
  ['shear', { bands: ({ shear }) => shear }],
  [
    'deck',
    {
      bands: ({ decks }) => decks,
      fact: band => {
        const { ice, level, guess } = band as Deck;
        return { ice, level, guess };
      },
      reach: 200
    }
  ],
  [
    'heap',
    {
      bands: air => heapOf(air, false),
      fact: (_, { heap }) => ({ kind: heap!.kind, ice: heap!.ice, suck: heap!.suck }),
      reach: 600
    }
  ],
  [
    'heap',
    {
      bands: air => heapOf(air, true),
      fact: (_, { heap }) => ({ kind: 'tower', ice: heap!.ice, suck: true }),
      reach: ANYWHERE
    }
  ],
  ['icing', { bands: ({ icing }) => icing }],
  falling('rain'),
  falling('sleet'),
  falling('snow'),
  falling('glaze'),
  [
    'storm',
    {
      bands: ({ storm, heap, wet, hour }) => {
        if (!storm) return [];
        const lo = heap?.lo ?? wet?.from ?? hour.ground + 1500;
        return [{ lo, hi: Math.max(heap?.hi ?? 0, hour.ground + 6000), k: storm }];
      },
      fact: (_, { storm }) => ({ dry: storm === 1 }),
      reach: ANYWHERE
    }
  ],
  ['fog', { bands: ({ fog, hour }) => (fog === null ? [] : [{ lo: hour.ground, hi: fog, k: 1 }]) }],
  [
    'haze',
    {
      bands: ({ haze, hour, lift }) =>
        haze > 0.25 ? [{ lo: hour.ground, hi: lift?.top ?? hour.ground + 800, k: haze }] : []
    }
  ]
];

export function readDay(hours: readonly Hour[]): Day {
  const airs = hours.map(read);
  return { airs, things: [...FOLLOWED.flatMap(([kind, how]) => follow(airs, kind, how)), ...arrivals(airs)] };
}
