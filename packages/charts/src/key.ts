/** What the marks of the charts mean, each with a sample of the mark. Quantities are in SI units, such as `{height 300}`, for `fillQuantities`. */
import { ALOFT, type Format } from '@av/pilot';
import { RULES as R, type Zone } from '@av/air';
import { NAMES, shapes, SHEARED } from '@av/sky';
import { dots, drawingParts, hatching, path, rect, words, type DrawingParts } from '@av/sky/svg';
import { liftStep, scales } from '@av/tokens';
import { chartIcons } from '@av/tokens/icons';
import { artAt } from '@av/ui';
import { CHIP, climbChip } from './edges.ts';
import { windChip } from './windchip.ts';

/** What a mark means, and details in small type. */
export type Entry = readonly [text: string, how?: string];
/** What the colour of the lift means. */
export const CLIMB_RATE = `As on the vario in the core: updraft minus {climb ${R.sink}} sink rate`;
export const TOP_OF_LIFT = 'Vario at zero, or cloud base';
/** The lines of the windgram, by their class in sky.css. */
export const CHART_LINES: readonly (readonly [name: string, title: string, ...entry: Entry])[] = [
  ['lift-edge', 'Top of lift', TOP_OF_LIFT],
  ['dry-top', 'Top of lift without cloud', 'Only where cloud base is lower'],
  ['mixed-top', 'Top of thermals', 'Above the top of lift: too weak to climb'],
  ['inversion', NAMES.inversion, 'Warmer air above. Thickness: strength'],
  ['condensation', 'Condensation level', 'Cumulus where thermals reach it'],
  ['freezing-level', NAMES.freeze, '{temperature 0}'],
  ['isotherm', 'Isotherms', 'Equal temperature']
];
type ChartRow = 'climb' | 'torn' | 'suck' | 'cover' | 'ground' | 'model' | 'humid' | 'barb';
export const CHART_ROWS: readonly (readonly [id: ChartRow, title: string, ...entry: Entry])[] = [
  ['climb', 'Strongest climb', 'For each hour'],
  ['torn', NAMES.shear, SHEARED],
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
export type SoundingRow = 'temperature' | 'dew' | 'trigger';
export const SOUNDING_ROWS: readonly (readonly [id: SoundingRow, title: string, ...entry: Entry])[] = [
  ['temperature', 'Temperature', 'Vertical: dry-adiabatic. Leaning right: stable'],
  ['dew', 'Dew point', 'Meets temperature at saturation', 'Small spread: moist layer'],
  [
    'trigger',
    'Trigger temperature',
    'At launch, for thermals well above it',
    'Dry adiabat through the warmest layer up to there'
  ]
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
/** Barbs by their half feathers. */
const BARBS = [0, 1, 2, 3, 10, 13] as const;

/* ---- the samples ---- */
const sample = (w: number, h: number, art: string, [x, y]: readonly [number, number] = [0, 0]): DrawingParts =>
  drawingParts('', { width: w, height: h, view: [x, y, w, h] }, art);
let made = 0;
/** A key can be on the page twice, so that each sample has ids of its own. */
function ownId(): string {
  made++;
  return `key-${made}`;
}
/** A box filled with a pattern. */
function filled(pattern: (id: string, gap: number) => string, gap: number): string {
  const id = ownId();
  return pattern(id, gap) + rect('', { width: 40, height: ROW_H }, { fill: id });
}
/** The top of the lift has the colour of the lift below it. */
const LIFTED: readonly string[] = ['lift-edge', 'dry-top'];
export function lineSample(name: string): DrawingParts {
  const lift = LIFTED.includes(name) ? rect('climb-band', { y: 7, width: 40, height: 7 }, { lift: liftStep(0) }) : '';
  return sample(40, 14, lift + path(name, 'M2 7H38', name === 'inversion' ? { strength: 1 } : {}));
}
const STRONG = { speed: 9, from: 250 };
const ROWS: Readonly<Record<ChartRow, (format: Format) => string>> = {
  climb: format => climbChip(20, format.climb(2.6), 2.6, 40),
  torn: () => shapes.climbArrows(10, 10, 20, 1.2, true) + artAt(chartIcons.shear, 31, 10, 'sm'),
  suck: () => shapes.updraft(20, 0, 2.6),
  cover: () => rect('cover', { y: 8, width: 40, height: 4 }, { share: 0.9 }),
  ground: format =>
    rect('key-ground', { y: 2, width: 40, height: 16 }) +
    words('ground-number', 20, 14, format.degrees(18), { size: 'xs', anchor: 'middle' }),
  model: () => path('model-ground', 'M0 20V9L14 6L26 8L40 5V20Z'),
  humid: () => filled(dots, 5),
  barb: format => shapes.barb(28, 7, STRONG, { half: format.halfFeather })
};
const ROW_H = 20;
/** An airspace over the place, with its floor. */
const zone = (kind: Zone['kind']): string => shapes.zoneArt(kind, { x: 0, width: 40, top: 0, foot: 15, edge: 'foot' });
export const rowSample = (id: ChartRow, format: Format): DrawingParts =>
  sample(40, ROW_H, ROWS[id](format), [0, id === 'climb' ? CHIP.y - (ROW_H - CHIP.height) / 2 : 0]);
export const soundingSample = (id: SoundingRow): DrawingParts =>
  id === 'trigger'
    ? sample(34, 20, artAt(chartIcons.thermo, 17, 10, 'sm'))
    : sample(34, 10, path(`curve ${id}`, 'M2 5H32'));
const CLOUD = { w: 92, h: 36 };
export function cloudSample({ look, cover, isLayer }: CloudSample, i: number): DrawingParts {
  const { w, h } = CLOUD;
  const slice = (share: number, top: number): shapes.Slice => ({ x: share * w, top, base: h - 4, cover, look });
  const cloud = [slice(0.04, 14), slice(0.3, 8), slice(0.6, 4), slice(0.96, 14)];
  return sample(w, h, shapes.cloudBody(cloud, { id: ownId(), puff: 26, isLayer, seed: i }));
}
/** The steps of the climb rate from weak to strong: the attribute for their colour, and where they begin. */
export const climbSteps = (format: Format) =>
  scales.climb.steps.map((from, i) => ({ step: liftStep(from), text: i ? format.climb(from) : '0' }));
/** Barbs with their speeds, on the southern half of the world with the feathers on the other side. */
export const barbSamples = ({ wind, halfFeather: half }: Format, south = false) =>
  BARBS.map(count => ({
    art: sample(44, 44, shapes.barb(11, 8, { from: 300, speed: count * half }, { size: 27, half, south }), [-22, -22]),
    text: count ? wind(count * half) : `<${wind(half / 2)}`
  }));
/** The colours of the wind in the air, each with the speed from which it holds. */
export const windLimits = (format: Format) =>
  (['care', 'no'] as const).map(verdict => {
    const chip = windChip(format, -6, 12, 1, { wind: { speed: ALOFT[verdict], from: 250 }, verdict });
    return { art: sample(48, 24, chip), text: 'or more' };
  });
const FALLING = { rate: 2, melt: null, gap: 9 } as const;
/** The weather, the airspace and the launch in the charts. */
export const weatherSamples = (): readonly { readonly name: string; readonly art: DrawingParts }[] =>
  Object.entries({
    [NAMES.rain]: shapes.fall(0, 40, 0, ROW_H, { ...FALLING, kind: 'rain' }),
    [NAMES.snow]: shapes.fall(0, 40, 0, ROW_H, { ...FALLING, kind: 'snow' }),
    [NAMES.fog]: shapes.fog(shapes.flat(0, 40, 9), ROW_H, ownId()),
    [NAMES.storm]: shapes.bolt(20, 10, 1),
    [NAMES.dry]: shapes.bolt(20, 10, 1, true),
    [NAMES.icing]: shapes.flake(12, 10, 5.2) + shapes.flake(28, 10, 5.2),
    [NAMES.wave]: shapes.waves(-3, 50, 0, ROW_H, 1),
    [NAMES.sink]: shapes.sinking(0, 40, -2, ROW_H + 4, 1),
    'Controlled airspace': zone('ctl'),
    'No-go': zone('nogo'),
    'Danger area': zone('danger'),
    'TMZ, RMZ': zone('radio'),
    Launch: path('launch-line', 'M0 10H40'),
    [NAMES.missing]: filled(hatching, 8)
  }).map(([name, art]) => ({ name, art: sample(40, ROW_H, art) }));
