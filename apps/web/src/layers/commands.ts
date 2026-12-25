/** What a tap on a layer, an overlay or a map style does. */
import { valueOf } from '@av/feed';
import { clamp } from '@av/sky/math';
import { act, define } from '../core/run.ts';
import { S, type LayerId, type Theme } from '../core/state.ts';
import { feed, isNow, middle } from '../core/world.ts';
import { MAIN, type Colour } from '../map/layers.ts';
import { turnHeights } from './height.ts';
import type { OverId } from './stickers.ts';

const THEMES: readonly Theme[] = ['stone', 'slate', 'chart', 'classic', 'sat'];
/** The one `by` places on in a ring. */
const next = <T>(ring: readonly T[], from: T, by: number): T =>
  ring[(ring.indexOf(from) + by + ring.length) % ring.length]!;

/** Colours never fade away entirely; they go in steps of a twentieth. */
export const fadeTo = (share: number): void => {
  S.map.fade = Math.round(clamp(share, 0.15) * 20) / 20;
};
/** The colour before the map went plain, for one key that switches back and forth. */
let before: Colour = 'climb';
function show(id: LayerId): void {
  const { map } = S;
  if (map.layer !== 'call') before = map.layer;
  map.layer = map.layer === id && !map.bare ? 'call' : id;
  map.bare = false;
  /* wind speed reads best with the wind moving over it */
  if (map.layer === 'speed' && !map.wind) Object.assign(map, { wind: true, flow: true });
}
/** Barbs or arrows; the kind that shows already goes away. */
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
  layer: id => show(id as LayerId),
  'next-layer'(by) {
    const colours = MAIN.filter(id => id !== 'call');
    /* a plain map starts at an end of the row */
    const from = S.map.layer === 'call' ? colours.at(Number(by) > 0 ? -1 : 0)! : S.map.layer;
    show(next(colours, from, Number(by)));
  },
  'last-layer': () => show(S.map.layer === 'call' ? before : 'call'),
  over(id) {
    const { map } = S;
    const key = id as OverId;
    map[key] = !map[key];
    if (key === 'airspace' && !map.airspace && S.pane === 'zone') act('close');
    /* a measurement only exists for now */
    if (key === 'live' && map.live && !isNow()) act('now');
  },
  /** How it is drawn: lines that flow, marks, numbers, highest and lowest. */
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
    S.map.bare = !S.map.bare;
  },
  above: turnHeights,
  fade: by => fadeTo(S.map.fade + Number(by)),
  theme(id) {
    const isStep = id === '+' || id === '-';
    S.theme = isStep ? next(THEMES, S.theme, id === '+' ? 1 : -1) : (id as Theme);
  },
  models() {
    S.models = !S.models;
  },
  model(id) {
    S.model = S.model === id ? null : id;
  },
  /** Through the forecasts of the place, and back to the best one. */
  'next-model'() {
    const runs = valueOf(feed().runs(middle())) ?? [];
    S.model = next([null, ...runs.map(({ model }) => model)], S.model, 1);
  },
  /** The week of the open launch is a page of it, that of another pane lies under it, and without one the list of launches has it. */
  week() {
    const { pane, page, week } = S;
    if (pane === 'launch') {
      S.week = page !== 'sky' || !week;
      S.page = 'sky';
      S.tall &&= !S.week;
    } else if (pane && pane !== 'layers') S.week = !week;
    else {
      S.pane = 'board';
      S.page = null;
      S.week = true;
    }
  }
});
