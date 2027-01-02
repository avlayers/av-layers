/** The marks of the launches in view. One launch is chosen: its mark has a ring, its name and the value of the layer. The others are signs. */
import { placeMarks, textWidth, type PlacedMark, type Room, type Stage } from '@av/map';
import { callText, xNear, type Call, type Spot } from '@av/pilot';
import { markOf, openPlace, representative, S, shownLayer } from '@av/state';
import { drawn, markFonts } from '@av/tokens';
import type { MarkKind } from '@av/ui';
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
const layerSpoken = (layer: NonNullable<ReturnType<typeof shownLayer>>, value: string, spot: Spot): string =>
  `${LAYERS[layer].name} ${isXcHazard(value) ? value.replace('XC ', '').toLowerCase() : withUnit(layer, value, spot)}`;
function textsOf({ spot, assessment: { call } }: Shown, value: string | null, isChosen: boolean) {
  const layer = shownLayer();
  const ofLayer = layer && value !== null ? [layerSpoken(layer, value, spot)] : [];
  return {
    value: S.map.numbers ? value : null,
    note: isChosen && layer && value !== null && value !== NOTHING ? noteOf(layer, value, spot) : null,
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
  const layer = shownLayer();
  const valueAt = valueReader();
  const byId = new Map<string, { readonly one: Shown; readonly rawValue: string | null }>();
  const requests = shown.map(one => {
    const { id, name, at } = one.spot;
    const isChosen = id === chosen;
    const rawValue = (S.map.numbers || isChosen) && layer ? valueAt(one) : null;
    byId.set(id, { one, rawValue });
    const [x, y] = stage.at(xNear(at[0], view.x), at[1]);
    const value = S.map.numbers ? rawValue : null;
    const note =
      isChosen && layer && rawValue !== null && rawValue !== NOTHING ? noteOf(layer, rawValue, one.spot) : null;
    return { id, name, x, y, note, value, chosen: isChosen, named: isNamed(id), blank: isBlank(one) };
  });
  const measure = (words: string, kind: keyof typeof markFonts) =>
    textWidth(stage.sheet('top'), words, markFonts[kind]);
  return placeMarks(requests, size, room, { isFar: view.k <= DOTS_TO, max: MAX_MARKS, measure }).map(placed => {
    const { one, rawValue } = byId.get(placed.id)!;
    if (placed.form === 'small') {
      return { spot: one.spot, call: one.assessment.call, placed, value: null, note: null, spoken: '', ring: null };
    }
    const isChosen = placed.id === chosen;
    const texts = textsOf(one, rawValue ?? valueAt(one), isChosen);
    const ring = S.pane === 'launch' ? 'open' : 'bars';
    return { spot: one.spot, call: one.assessment.call, placed, ...texts, ring: isChosen ? ring : null };
  });
}

type SmallKind = Exclude<MarkKind, 'wait'>;
/** Draw order and cell precedence for small signs: higher safety urgency wins its cell and draws on top. */
const PRIORITY: Readonly<Record<SmallKind, number>> = { unknown: 0, ok: 1, care: 2, no: 3 };
/** Cell size for deduplicating overlapping small signs, px. */
const CELL = 5;

/** Traces a small verdict sign centred on `(x, y)`: circle, triangle, or rounded square, distinct without colour at 8 px. */
function traceVerdict(c: CanvasRenderingContext2D, kind: SmallKind, x: number, y: number): void {
  c.beginPath();
  if (kind === 'ok') c.arc(x, y, 4, 0, Math.PI * 2);
  else if (kind === 'care') {
    c.moveTo(x, y - 4.6);
    c.lineTo(x + 4.8, y + 3.6);
    c.lineTo(x - 4.8, y + 3.6);
    c.closePath();
  } else if (kind === 'no') c.roundRect(x - 3.6, y - 3.6, 7.2, 7.2, 1.4);
  else c.arc(x, y, 3.5, 0, Math.PI * 2);
}

/** Keeps the highest-priority small sign per screen cell, bucketed in ascending draw order. */
function bucketSmall(marks: readonly LaunchMark[]): readonly (readonly { mark: LaunchMark; kind: SmallKind }[])[] {
  const cells = new Map<number, { mark: LaunchMark; kind: SmallKind; rank: number }>();
  for (const mark of marks) {
    const kind = markOf(mark.call);
    if (kind === 'wait') continue;
    const rank = PRIORITY[kind];
    const gx = Math.floor(mark.placed.x / CELL) + 1024;
    const gy = Math.floor(mark.placed.y / CELL) + 1024;
    const key = gx * 65536 + gy;
    const prev = cells.get(key);
    if (!prev || rank > prev.rank || (rank === prev.rank && !mark.call.soft && prev.mark.call.soft)) {
      cells.set(key, { mark, kind, rank });
    }
  }
  const buckets: { mark: LaunchMark; kind: SmallKind }[][] = [[], [], [], []];
  for (const entry of cells.values()) buckets[entry.rank]!.push(entry);
  return buckets;
}

/** Draws launches without room for a button as small signs in their verdict's shape and colour. */
export function drawSmallLaunches(c: CanvasRenderingContext2D, marks: readonly LaunchMark[], room?: Room): void {
  if (!marks.length) return;
  c.save();
  c.lineJoin = 'round';
  for (const bucket of bucketSmall(marks)) {
    for (const { mark, kind } of bucket) {
      const color = drawn.verdict[kind];
      const { x, y } = mark.placed;
      room?.take([x - 6, y - 6, x + 6, y + 6]);
      traceVerdict(c, kind, x, y);
      if (mark.call.soft || kind === 'unknown') {
        c.strokeStyle = drawn.halo;
        c.lineWidth = 3.2;
        c.stroke();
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
  }
  c.restore();
}
