/** Commands for layers, overlays, the wind, map styles and models. */
import { valueOf } from '@av/feed';
import { clamp } from '@av/sky/math';
import { land, plainLand } from '@av/tokens';
import { isNow } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { closePane, openPane } from '../core/navigation.ts';
import { act, define, named } from '../core/run.ts';
import { assign, middle, OPACITY, OVERLAYS, S, type LayerId } from '../core/state.ts';
import { choose } from '../core/store/borrowed.ts';
import { MAIN, COLOURS, type Colour } from '../map/layers.ts';
import { mapStyles } from '../map/photo.ts';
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
  if (map.layer === 'speed' && !map.wind) assign(map, { wind: true, flow: true });
}
/** The last map style without pictures. */
let drawnLand = plainLand;
/** Selects barbs or arrows, or hides the ones that show. */
function toggleMarks(mark: 'barb' | 'arrow'): void {
  const { map } = S;
  const isShown = map.marks && map.mark === mark;
  assign(map, isShown ? { marks: false, flow: true } : { marks: true, mark });
}
define({
  layers() {
    if (S.pane === 'layers') closePane();
    else openPane('layers', { over: true });
  },
  layer: id => show(named(MAIN, id)),
  'next-layer'(by) {
    /* without a layer it starts at the first or the last one */
    const from = S.map.layer === 'call' ? COLOURS.at(Number(by) > 0 ? -1 : 0)! : S.map.layer;
    show(next(COLOURS, from, Number(by)));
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
    S.theme = isStep ? next(mapStyles(), S.theme, id === '+' ? 1 : -1) : named(mapStyles(), id);
    choose('theme');
  },
  /** Satellite pictures, and back to the last map style. */
  photo() {
    const { theme } = S;
    const photo = mapStyles().find(id => land[id].photo);
    if (!photo) return;
    S.theme = theme === photo ? drawnLand : photo;
    if (theme !== photo) drawnLand = theme;
    choose('theme');
  },
  models() {
    S.models = !S.models;
  },
  model(id) {
    S.model = S.model === id ? null : id;
    choose('model');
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
