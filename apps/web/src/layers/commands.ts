/** Commands for layers, overlays, the wind, map styles and models. */
import { XC_POLARS_LIST } from '@av/feed';
import { clamp } from '@av/air/math';
import {
  act,
  update,
  define,
  DRAWINGS,
  named,
  OPACITY,
  OVERLAYS,
  runsAtMiddle,
  S,
  toggleLayers,
  XC_SHAPES,
  XC_WINDOWS,
  type LayerId
} from '@av/state';
import { choose } from '@av/state/store';
import { land, plainLand } from '@av/tokens';
import { inSteps, rollback, slider } from '../dom/touch.ts';
import { COLOURS, type Colour } from '../map/layers.ts';
import { mapStyles } from '../map/photo.ts';
import { turnHeights } from './height.ts';

/** The item `by` places after `from`; after the last one comes the first. */
const next = <T>(ring: readonly T[], from: T, by: number): T =>
  ring[(ring.indexOf(from) + by + ring.length) % ring.length]!;

/** Sets the opacity of the colours, in steps of 0.05. */
export const fadeTo = (share: number): void => {
  update(S.map, { opacity: Math.round(clamp(share, ...OPACITY) * 20) / 20 });
};
/** The last coloured layer, for the shortcut that toggles it. */
let before: Colour = 'top';
function show(id: LayerId): void {
  const { map } = S;
  if (map.layer !== 'call') before = map.layer;
  update(map, { layer: map.layer === id && !map.hidesLayer ? 'call' : id, hidesLayer: false });
  /* the speed layer shows with the moving lines */
  if (map.layer === 'speed' && !map.wind) update(map, { wind: true, flow: true });
}
const setXc = (patch: Partial<typeof S.xc>, key: string): void => {
  update(S, { xc: { ...S.xc, ...patch } });
  choose(key);
};
/** The last map style without pictures. */
let drawnLand = plainLand;
define({
  layers: toggleLayers,
  layer: id => show(named([...COLOURS, 'call'], id)),
  'next-layer'(by) {
    /* without a layer it starts at the first or the last one */
    const from = S.map.layer === 'call' ? COLOURS.at(Number(by) > 0 ? -1 : 0)! : S.map.layer;
    show(next(COLOURS, from, Number(by)));
  },
  'last-layer': () => show(S.map.layer === 'call' ? before : 'call'),
  over(id) {
    const { map } = S;
    const key = named(OVERLAYS, id);
    update(map, { [key]: !map[key] });
  },
  /** The wind always has trails, barbs or both. */
  drawn(name) {
    const { map } = S;
    const id = named(DRAWINGS, name);
    update(map, { [id]: !map[id] });
    if (!map.flow && !map.marks) {
      if (id === 'flow') update(map, { marks: true });
      if (id === 'marks') update(map, { flow: true });
    }
  },
  bare() {
    update(S.map, { hidesLayer: !S.map.hidesLayer });
  },
  above: turnHeights,
  fade: by => fadeTo(S.map.opacity + Number(by)),
  theme(id) {
    const isStep = id === '+' || id === '-';
    update(S, { theme: isStep ? next(mapStyles(), S.theme, id === '+' ? 1 : -1) : named(mapStyles(), id) });
    choose('theme');
  },
  /** Satellite pictures, and back to the last map style. */
  photo() {
    const { theme } = S;
    const photo = mapStyles().find(id => land[id].photo);
    if (!photo) return;
    update(S, { theme: theme === photo ? drawnLand : photo });
    if (theme !== photo) drawnLand = theme;
    choose('theme');
  },
  /** Unfolds the models or the map styles in the picker, or folds them. */
  more(name) {
    const id = named(['models', 'land'], name);
    update(S, { more: S.more === id ? null : id });
  },
  /** Without an id the best model for every hour. */
  model(id) {
    update(S, { model: id || null });
    choose('model');
  },
  /** Selects the next model of the place, and after the last one the best model. */
  'next-model'() {
    update(S, { model: next([null, ...runsAtMiddle().map(({ model }) => model)], S.model, 1) });
    choose('model');
  },
  'xc-shape': v => setXc({ shape: named(XC_SHAPES, v) }, 'xcShape'),
  'xc-win': v => setXc({ window: named(XC_WINDOWS, v) }, 'xcWindow'),
  'xc-polar': v => setXc({ polar: named(XC_POLARS_LIST, v) }, 'xcPolar'),
  'xc-haz': () => setXc({ hatches: !S.xc.hatches }, 'xcHatches'),
  'xc-start': v => setXc({ start: named(XC_WINDOWS, v) }, 'xcStart')
});

/** Length of a swipe to the next layer, px. */
const SWIPE = 52;
slider('key', {
  snapshot() {
    const previous = before;
    const layer = rollback(S.map, 'layer', 'hidesLayer', 'wind', 'flow');
    return () => {
      before = previous;
      layer();
    };
  },
  ...inSteps(SWIPE, steps => act(`next-layer:${-Math.sign(steps)}`))
});
