/** Commands for layers, overlays, the wind, map styles and models. */
import { valueOf } from '@av/feed';
import { clamp } from '@av/sky/math';
import { isNow } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { openPane } from '../core/navigation.ts';
import { act, define, named } from '../core/run.ts';
import { middle, OPACITY, OVERLAYS, S, THEMES, type LayerId } from '../core/state.ts';
import { MAIN, type Colour } from '../map/layers.ts';
import { turnHeights } from './height.ts';

/** The item `by` places after `from`; after the last one comes the first. */
const next = <T>(ring: readonly T[], from: T, by: number): T =>
  ring[(ring.indexOf(from) + by + ring.length) % ring.length]!;

/** Sets the opacity of the colours, in steps of 0.05. */
export const fadeTo = (share: number): void => {
  S.map.opacity = Math.round(clamp(share, ...OPACITY) * 20) / 20;
};
/** The last coloured layer, for the shortcut that toggles it. */
let before: Colour = 'climb';
function show(id: LayerId): void {
  const { map } = S;
  if (map.layer !== 'call') before = map.layer;
  map.layer = map.layer === id && !map.hidesLayer ? 'call' : id;
  map.hidesLayer = false;
  /* the speed layer shows with the moving lines */
  if (map.layer === 'speed' && !map.wind) Object.assign(map, { wind: true, flow: true });
}
/** Selects barbs or arrows, or hides the ones that show. */
function toggleMarks(mark: 'barb' | 'arrow'): void {
  const { map } = S;
  const isShown = map.marks && map.mark === mark;
  Object.assign(map, isShown ? { marks: false, flow: true } : { marks: true, mark });
}
define({
  layers() {
    S.pane = S.pane === 'layers' ? null : 'layers';
    S.page = null;
    S.week = false;
    S.tall = false;
    S.models = false;
  },
  layer: id => show(named(MAIN, id)),
  'next-layer'(by) {
    const colours = MAIN.filter(id => id !== 'call');
    /* without a layer it starts at the first or the last one */
    const from = S.map.layer === 'call' ? colours.at(Number(by) > 0 ? -1 : 0)! : S.map.layer;
    show(next(colours, from, Number(by)));
  },
  'last-layer': () => show(S.map.layer === 'call' ? before : 'call'),
  over(id) {
    const { map } = S;
    const key = named(OVERLAYS, id);
    map[key] = !map[key];
    if (key === 'airspace' && !map.airspace && S.pane === 'zone') act('close');
    /* measurements exist only for the present */
    if (key === 'live' && map.live && !isNow()) act('now');
  },
  /** Toggles moving lines, barbs, arrows, values, or the highest and lowest value. */
  drawn(id) {
    const { map } = S;
    if (id === 'barb' || id === 'arrow') toggleMarks(id);
    else if (id === 'numbers' || id === 'peaks') map[id] = !map[id];
    else if (id === 'flow') {
      map.flow = !map.flow;
      map.marks ||= !map.flow;
    }
  },
  bare() {
    S.map.hidesLayer = !S.map.hidesLayer;
  },
  above: turnHeights,
  fade: by => fadeTo(S.map.opacity + Number(by)),
  theme(id) {
    const isStep = id === '+' || id === '-';
    S.theme = isStep ? next(THEMES, S.theme, id === '+' ? 1 : -1) : named(THEMES, id);
  },
  models() {
    S.models = !S.models;
  },
  model(id) {
    S.model = S.model === id ? null : id;
  },
  /** Selects the next model of the place, and after the last one the best model. */
  'next-model'() {
    const runs = valueOf(feed().runs(middle())) ?? [];
    S.model = next([null, ...runs.map(({ model }) => model)], S.model, 1);
  },
  /** The week: a page of the open launch, rows below any other pane, or the list of launches. */
  week() {
    const { pane, page, week } = S;
    if (pane === 'launch') {
      S.week = page !== 'sky' || !week;
      S.page = 'sky';
      S.tall &&= !S.week;
    } else if (pane && pane !== 'layers') S.week = !week;
    else {
      openPane('board');
      S.week = true;
    }
  }
});
