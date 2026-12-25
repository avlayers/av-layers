/** One frame of the map, from the bottom up. The open pane adds to it with its tool (tools.ts). */
import { render as renderInto } from 'preact';
import { placeLabel, placeMarks, Room, textWidth, writeNames, type Rect, type Stage } from '@av/map';
import type { Spot } from '@av/pilot';
import { mapStyle, markFonts, type MapStyle } from '@av/tokens';
import { representative } from '../core/bars.ts';
import { format } from '../core/format.ts';
import { isWide } from '../core/size.ts';
import { openPlace, S } from '../core/state.ts';
import { setView } from '../core/view.ts';
import { keepFocus } from '../parts/keepFocus.ts';
import { lookAhead } from './ahead.ts';
import { isFlying } from './camera.ts';
import { drawColours } from './colours.ts';
import { fieldAt, valueReader } from './fields.ts';
import { drawFlow } from './flow.ts';
import { updateLaunches, type Shown } from './launches.ts';
import { LAYERS, shownLayer } from './layers.ts';
import { drawAirspace, drawConvergence, drawPressure } from './lines.ts';
import { Marks, type LaunchMark, type PlacedExtra } from './Marks.tsx';
import { drawNumbers, drawPeaks } from './numbers.ts';
import { drawShade } from './shade.ts';
import { standingMarks } from './standing.ts';
import { stationMarks } from './stations.ts';
import { openTool, type Extra } from './tools.ts';
import { drawClouds, drawRain } from './weather.ts';
import { drawWindMarks } from './windmarks.ts';

/** Pixels per unit: up to the first one marks are dots, from the second one on saved launches have names, from the third one on all. */
const DOTS_TO = 0.5;
const SAVED_FROM = 0.7;
const NAMES_FROM = 2.1;
/** Room for a mark other than a launch, how far outside the screen it is still drawn, and the room of a landing, px. */
const EXTRA = 16;
const OUTSIDE = 40;
const LANDING = 9;

export const isDarkMap = (): boolean => S.theme === 'slate' || S.theme === 'sat';
/** Areas below buttons, measured after every render of the page. */
let blocked: readonly Rect[] = [];
export const setBlocked = (rects: readonly Rect[]): void => {
  blocked = rects;
};
const square = (x: number, y: number, half: number): Rect => [x - half, y - half, x + half, y + half];

/** Styles for what is on the land, and for what is on the coloured layer. */
function stylesNow(): { readonly onLand: MapStyle; readonly onColours: MapStyle } {
  const onLand = isDarkMap() ? mapStyle.dark : mapStyle.light;
  return { onLand, onColours: shownLayer() ? mapStyle.dark : onLand };
}
function paintSheets(stage: Stage): void {
  const layer = shownLayer();
  const { onLand, onColours } = stylesNow();
  if (layer) drawColours(stage, layer);
  else stage.clear('colours');
  stage.sheet('colours').canvas.style.setProperty('--fade', String(S.map.opacity));

  const lines = stage.clear('lines');
  drawAirspace(stage);
  openTool()?.under?.(stage, lines);
  drawConvergence(stage, lines);
  if (S.map.cloud) drawClouds(stage, lines, fieldAt('cover', S.t));
  if (S.map.rain) drawRain(stage, lines, fieldAt('rain', S.t), fieldAt('storm', S.t));
  drawFlow(stage, onColours);
  if (!isFlowing()) drawWindMarks(stage, lines, onColours);
  drawShade(stage, lines, onLand);
}
/** Barbs are drawn above the trails, and without trails below everything else. */
const isFlowing = (): boolean => S.map.flow && S.map.wind;

/** Places the marks other than launches. All of them take their room before the first label is placed. */
function placeExtras(stage: Stage, room: Room, extras: readonly Extra[]): readonly PlacedExtra[] {
  const { size } = stage;
  const seen = extras.flatMap(extra => {
    const [px, py] = stage.at(...extra.at);
    const [dx, dy] = extra.shift ?? [0, 0];
    const [x, y] = [px + dx, py + dy];
    const isIn = x >= -OUTSIDE && y >= -OUTSIDE && x <= size.w + OUTSIDE && y <= size.h + OUTSIDE;
    const isUnderButton = extra.kind === 'landing' && !room.open(square(x, y, LANDING));
    return isIn && !isUnderButton ? [{ extra, x, y }] : [];
  });
  for (const { extra, x, y } of seen) if (extra.room !== 0) room.take(square(x, y, extra.room ?? EXTRA));
  return seen.map(({ extra, x, y }) => {
    const { label, on: ring = false, labelLeft: leftFirst = false } = extra;
    if (!label) return { extra, x, y, side: null };
    const wide = textWidth(stage.sheet('top'), label, markFonts.label) + 6;
    return { extra, x, y, side: placeLabel({ x, y, wide, ring, leftFirst }, size, room) };
  });
}
/** The value of the coloured layer at a launch: from its own forecast if the layer has one there, else from the map. */
function valueFormatter(): (shown: Shown) => string | null {
  const layer = shownLayer();
  if (!layer) return () => null;
  const { at, step, ...info } = LAYERS[layer];
  if (at) return ({ assessment, spot }) => at(assessment, spot);
  const read = valueReader(layer);
  return ({ spot }) => {
    const value = read?.(...spot.at) ?? null;
    return value === null ? null : (info.format ?? step)(value);
  };
}
function placeLaunches(
  stage: Stage,
  room: Room,
  all: readonly Shown[],
  open: string | undefined
): readonly LaunchMark[] {
  const { view, size } = stage;
  const shown = S.map.launches ? all : all.filter(({ spot }) => spot.id === openPlace(S)?.id);
  const valueAt = valueFormatter();
  const representativeId = representative()?.id;
  const saved = new Set(S.saved.map(({ id }) => id));
  const isNamed = ({ id }: Spot): boolean =>
    S.words || id === representativeId || view.k > NAMES_FROM || (view.k > SAVED_FROM && saved.has(id));
  const marks = new Map(shown.map(one => [one.spot.id, { shown: one, value: valueAt(one) }]));
  const requests = [...marks.values()].map(({ shown: { spot, x, y }, value }) => ({
    id: spot.id,
    x,
    y,
    name: spot.name,
    open: spot.id === open,
    named: isNamed(spot),
    ...(value === null ? {} : { value })
  }));
  const measure = (words: string, kind: 'name' | 'value') => textWidth(stage.sheet('top'), words, markFonts[kind]);
  return placeMarks(requests, size, room, { isFar: view.k <= DOTS_TO, measure }).map(placed => ({
    placed,
    ...marks.get(placed.id)!
  }));
}
export function paint(stage: Stage): void {
  const { onLand, onColours } = stylesNow();
  const tool = openTool();
  setView(stage.bounds(OUTSIDE), stage.busy || isFlying());
  paintSheets(stage);

  /* room is given to the marks of the open pane first, then to launches, other marks, numbers and names */
  const room = new Room(blocked);
  const added = placeExtras(stage, room, tool?.marks?.() ?? []);
  const inView = updateLaunches(stage);
  if (S.map.launches) lookAhead(inView.some(({ assessment }) => assessment.call.waiting));
  const open = S.pane === 'launch' || (isWide() && !S.pane) ? S.site?.id : undefined;
  const launches = placeLaunches(stage, room, inView, open);
  const pins = launches.map(({ placed }) => placed);
  const others = placeExtras(stage, room, [...stationMarks(stage, pins, room), ...standingMarks()]);
  const marks = <Marks launches={launches} extras={[...others, ...added]} open={open} />;
  keepFocus(() => renderInto(marks, stage.marks));

  const top = stage.clear('top');
  if (isFlowing()) drawWindMarks(stage, top, onColours);
  drawPressure(stage, top, onLand, room);
  drawPeaks(stage, top, room);
  drawNumbers(stage, top, onLand, room);
  writeNames(top, stage.land?.names() ?? [], stage, room, {
    style: onLand.names,
    wordy: S.words,
    height: metres => format().height(metres)
  });
  tool?.over?.(stage, top);
}
