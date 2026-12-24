/** What a tap on a layer, an overlay or a map style does. */
import { act, define } from '../core/run.ts';
import { S, type LayerId, type Theme } from '../core/state.ts';
import { isNow } from '../core/world.ts';
import { MAIN, type Colour } from '../map/layers.ts';
import type { OverId } from './scenes.ts';

const THEMES: readonly Theme[] = ['stone', 'slate', 'chart', 'classic', 'sat'];
export const fadeTo = (share: number): void => {
  S.map.fade = Math.round(Math.max(0.15, Math.min(1, share)) * 20) / 20;
};
/** The colour before the map went plain, for one key that switches back and forth. */
let before: Colour = 'climb';
function show(id: LayerId): void {
  const { map } = S;
  if (map.layer !== 'call') before = map.layer;
  map.layer = map.layer === id && !map.bare ? 'call' : id;
  map.bare = false;
  if (map.layer === 'speed' && !map.wind) {
    map.wind = true;
    map.flow = true;
  } /* wind speed reads best with the wind moving over it */
}
define({
  layers() {
    S.pane = S.pane === 'layers' ? null : 'layers';
    S.week = S.tall = S.models = false;
    S.page = null;
  },
  layer: id => show(id as LayerId),
  'next-layer'(by) {
    const ids = MAIN.filter(id => id !== 'call');
    const at = ids.findIndex(id => id === S.map.layer);
    const next = ids[(at + Number(by) + ids.length) % ids.length]!;
    if (S.map.layer !== next) show(next);
  },
  'last-layer'() {
    show(S.map.layer === 'call' ? before : 'call');
  },
  over(id) {
    const { map } = S;
    const key = id as OverId;
    map[key] = !map[key];
    if (key === 'airspace' && !map.airspace && S.pane === 'zone') act('close');
    if (key === 'live' && map.live && !isNow()) act('now'); /* a measurement only exists for now */
  },
  /** How it is drawn: lines that flow, marks, numbers, highest and lowest. */
  drawn(id) {
    const { map } = S;
    if (id === 'flow') {
      map.flow = !map.flow;
      if (!map.flow && !map.marks) map.marks = true;
    } else if (id === 'barb' || id === 'arrow') {
      if (map.marks && map.mark === id) {
        map.marks = false;
        map.flow = true;
      } else {
        map.marks = true;
        map.mark = id;
      }
    } else if (id === 'numbers' || id === 'peaks') map[id] = !map[id];
  },
  bare() {
    S.map.bare = !S.map.bare;
  },
  fade: by => fadeTo(S.map.fade + Number(by)),
  theme(id) {
    S.theme =
      id === '+' || id === '-'
        ? THEMES[(THEMES.indexOf(S.theme) + (id === '+' ? 1 : -1) + THEMES.length) % THEMES.length]!
        : (id as Theme);
  },
  models() {
    S.models = !S.models;
  },
  model(id) {
    S.model = S.model === id ? null : id;
  },
  week() {
    const { pane } = S;
    if (pane === 'launch') {
      S.week = S.page === 'sky' ? !S.week : true;
      S.page = 'sky';
      if (S.week) S.tall = false;
    } else if (pane && pane !== 'layers') S.week = !S.week;
    else {
      S.pane = 'board';
      S.page = null;
      S.week = true;
    }
  }
});
