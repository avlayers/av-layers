/** The marks of the launches in view. One launch is chosen: its mark has a ring, its name and the value of the layer. The others are signs. */
import { placeMarks, textWidth, type PlacedMark, type Room, type Stage } from '@av/map';
import { callText, xNear, type Call, type Spot } from '@av/pilot';
import { drawn, markFonts } from '@av/tokens';
import type { MarkKind } from '@av/ui';
import { markOf } from '../core/assessment.ts';
import { representative } from '../core/bars.ts';
import { openPlace, S, shownLayer } from '../core/state.ts';
import { textReader } from './fields.ts';
import type { Shown } from './launches.ts';
import { isXcHazard, LAYERS, NOTHING, noteOf, withUnit } from './layers.ts';

/** Pixels per unit: up to the first one marks are dots, from the second one on saved launches have names, from the third one on all. */
const DOTS_TO = 0.5;
const SAVED_FROM = 0.7;
const NAMES_FROM = 2.1;
/** Most launches with a button on the map; further ones are drawn on a canvas. */
const MAX_MARKS = 260;

export interface LaunchMark {
  readonly spot: Spot;
  readonly call: Call;
  readonly placed: PlacedMark;
  /** A number beside the sign, and a line below the name. */
  readonly value: string | null;
  readonly note: string | null;
  /** The name, the verdict and the value, for screen readers and the mouse. */
  readonly spoken: string;
  /** The ring of the chosen launch, which is open or not. */
  readonly ring: 'open' | 'bars' | null;
}
/** The open launch, the start of the open glide, or the one whose hours the time bar has. */
function chosenId(): string | undefined {
  if (S.pane === 'launch') return S.site?.id;
  return S.pane === 'glide' ? S.glide.from?.spot?.id : representative()?.id;
}
/** The value of the coloured layer at each launch, as text. Null without one. */
function valueReader(): (shown: Shown) => string | null {
  const layer = shownLayer();
  const textAt = layer && textReader(layer);
  return ({ assessment, spot }) => textAt?.(assessment, spot) ?? null;
}
const isBlank = ({ assessment: { facts, call } }: Shown): boolean => facts === null && !call.waiting;
const layerSpoken = (layer: NonNullable<ReturnType<typeof shownLayer>>, value: string): string =>
  `${LAYERS[layer].name} ${isXcHazard(value) ? value.replace('XC ', '').toLowerCase() : withUnit(layer, value)}`;
function textsOf({ spot, assessment: { call } }: Shown, value: string | null, isChosen: boolean) {
  const layer = shownLayer();
  const ofLayer = layer && value !== null ? [layerSpoken(layer, value)] : [];
  return {
    value: S.map.numbers ? value : null,
    note: isChosen && layer && value !== null && value !== NOTHING ? noteOf(layer, value) : null,
    spoken: [spot.name, callText(call), ...ofLayer].join(', ')
  };
}
/** Gives the launches their room on the map, most important first. */
export function placeLaunches(stage: Stage, room: Room, all: readonly Shown[]): readonly LaunchMark[] {
  const { view, size } = stage;
  const shown = S.map.launches ? all : all.filter(({ spot }) => spot.id === openPlace(S)?.id);
  const chosen = chosenId();
  const saved = new Set(S.saved.map(({ id }) => id));
  /* the pane of a glide has the name of its start */
  const isNamed = (id: string): boolean =>
    S.words || view.k > NAMES_FROM || (view.k > SAVED_FROM && saved.has(id)) || (id === chosen && S.pane !== 'glide');
  const valueAt = valueReader();
  const marks = new Map(
    shown.map(one => [one.spot.id, { one, ...textsOf(one, valueAt(one), one.spot.id === chosen) }])
  );
  const requests = [...marks.values()].map(({ one, value, note }) => {
    const { id, name, at } = one.spot;
    const [x, y] = stage.at(xNear(at[0], view.x), at[1]);
    return { id, name, x, y, note, value, chosen: id === chosen, named: isNamed(id), blank: isBlank(one) };
  });
  const measure = (words: string, kind: keyof typeof markFonts) =>
    textWidth(stage.sheet('top'), words, markFonts[kind]);
  return placeMarks(requests, size, room, { isFar: view.k <= DOTS_TO, max: MAX_MARKS, measure }).map(placed => {
    const { one, ...texts } = marks.get(placed.id)!;
    const ring = S.pane === 'launch' ? 'open' : 'bars';
    return { spot: one.spot, call: one.assessment.call, placed, ...texts, ring: placed.id === chosen ? ring : null };
  });
}

/** Traces a small verdict sign centred on `(x, y)`: circle, triangle, or rounded square, matching `@av/ui`. */
function traceVerdict(c: CanvasRenderingContext2D, kind: Exclude<MarkKind, 'wait'>, x: number, y: number): void {
  c.beginPath();
  if (kind === 'ok') c.arc(x, y, 4, 0, Math.PI * 2);
  else if (kind === 'care') {
    c.moveTo(x, y - 4.6);
    c.lineTo(x + 4.8, y + 3.6);
    c.lineTo(x - 4.8, y + 3.6);
    c.closePath();
  } else if (kind === 'no') c.roundRect(x - 3.6, y - 3.6, 7.2, 7.2, 1.4);
  else c.arc(x, y, 3, 0, Math.PI * 2);
}

/** Draws launches without room for a button as small signs in their verdict's shape and colour. */
export function drawSmallLaunches(c: CanvasRenderingContext2D, marks: readonly LaunchMark[]): void {
  if (!marks.length) return;
  c.save();
  c.lineJoin = 'round';
  for (const { call, placed } of marks) {
    const kind = markOf(call);
    if (kind === 'wait') continue;
    const color = drawn.verdict[kind];
    traceVerdict(c, kind, placed.x, placed.y);
    if (call.soft && kind !== 'unknown') {
      c.fillStyle = drawn.halo;
      c.fill();
      c.strokeStyle = color;
      c.lineWidth = 1.6;
      c.stroke();
    } else {
      c.strokeStyle = drawn.halo;
      c.lineWidth = 2.4;
      c.stroke();
      c.fillStyle = color;
      c.fill();
    }
  }
  c.restore();
}
