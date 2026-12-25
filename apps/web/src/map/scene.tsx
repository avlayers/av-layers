/** Everything on the map in one frame, from the ground up. What a pane adds comes from its tool (tools.ts). */
import { render as renderInto } from 'preact';
import { placeLabel, placeMarks, Room, textWidth, writeNames, type Rect, type Stage } from '@av/map';
import type { Spot } from '@av/pilot';
import { speaker } from '../core/bars.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { setView, U } from '../core/world.ts';
import { lookAhead } from './ahead.ts';
import { isFlying } from './camera.ts';
import { drawColours } from './colours.ts';
import { fieldAt, valueReader } from './fields.ts';
import { drawFlow } from './flow.ts';
import { FONT } from './font.ts';
import { updateLaunches, type Shown } from './launches.ts';
import { LAYERS, shownLayer } from './layers.ts';
import { drawAirspace, drawMeeting, drawPressure } from './lines.ts';
import { Marks, type LaunchMark, type PlacedExtra } from './Marks.tsx';
import { drawNumbers, drawPeaks } from './numbers.ts';
import { drawShade } from './shade.ts';
import { standingMarks } from './standing.ts';
import { stationMarks } from './stations.ts';
import { openTool, type Extra } from './tools.ts';
import { drawClouds, drawRain } from './weather.ts';
import { drawWindMarks } from './windmarks.ts';

const NAME = `720 14px ${FONT}`;
const VALUE = `700 13.5px ${FONT}`;
const LABEL = `720 14.5px ${FONT}`;
/** Pixels per unit up to which every mark is a dot, and from which saved launches and then all of them have names. */
const DOTS_TO = 0.5;
const SAVED_FROM = 0.7;
const NAMES_FROM = 2.1;
/** Room a mark that is not a launch takes, how far outside the screen it still shows, and the room of a landing, px. */
const EXTRA = 16;
const OUTSIDE = 40;
const LANDING = 9;

export const isDarkMap = (): boolean => S.theme === 'slate' || S.theme === 'sat';
/** Places under buttons, measured after every render of the page. */
let blocked: readonly Rect[] = [];
export const setBlocked = (rects: readonly Rect[]): void => {
  blocked = rects;
};
const square = (x: number, y: number, half: number): Rect => [x - half, y - half, x + half, y + half];

/** Colours, then lines, then weather and wind. */
function paintSheets(stage: Stage, isDark: boolean): void {
  const layer = shownLayer();
  if (layer) drawColours(stage, layer);
  else stage.clear('colours');
  const { style } = stage.sheet('colours').canvas;
  style.setProperty('opacity', String(S.map.fade));
  style.setProperty('mix-blend-mode', isDark ? 'normal' : 'multiply');

  const lines = stage.clear('lines');
  drawAirspace(stage);
  openTool()?.under?.(stage, lines);
  drawMeeting(stage, lines);
  if (S.map.cloud) drawClouds(stage, lines, fieldAt('cover', S.t));
  if (S.map.rain) drawRain(stage, lines, fieldAt('rain', S.t), fieldAt('storm', S.t));
  drawFlow(stage, isDark);
  if (!isFlowing()) drawWindMarks(stage, lines, isDark);
  drawShade(stage, lines, isDark);
}
/** Barbs lie over moving wind, and under everything else without it. */
const isFlowing = (): boolean => S.map.flow && S.map.wind;

/** Takes room for marks that are not launches: for all of them, before the first label looks for some. */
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
    const wide = textWidth(stage.sheet('top'), label, LABEL) + 6;
    return { extra, x, y, side: placeLabel({ x, y, wide, ring, leftFirst }, size, room) };
  });
}
/** What the layer on the map says at a launch: the launch itself where it knows better, else the colour under it. */
function valueSayer(): (shown: Shown) => string | null {
  const layer = shownLayer();
  if (!layer) return () => null;
  const { at, say, step } = LAYERS[layer];
  if (at) return ({ look, spot }) => at(look, spot);
  const read = valueReader(layer);
  return ({ spot }) => {
    const value = read?.(...spot.at) ?? null;
    return value === null ? null : (say ?? step)(value);
  };
}
function placeLaunches(
  stage: Stage,
  room: Room,
  all: readonly Shown[],
  open: string | undefined
): readonly LaunchMark[] {
  const { view, size } = stage;
  const shown = S.map.launches ? all : all.filter(({ spot }) => S.pane === 'launch' && spot.id === S.site?.id);
  const valueAt = valueSayer();
  const voice = speaker()?.id;
  const saved = new Set(S.saved.map(({ id }) => id));
  const isNamed = ({ id }: Spot): boolean =>
    S.words || id === voice || view.k > NAMES_FROM || (view.k > SAVED_FROM && saved.has(id));
  const marks = new Map(shown.map(one => [one.spot.id, { shown: one, value: valueAt(one) }]));
  const wishes = [...marks.values()].map(({ shown: { spot, x, y }, value }) => ({
    id: spot.id,
    x,
    y,
    name: spot.name,
    open: spot.id === open,
    named: isNamed(spot),
    ...(value === null ? {} : { value })
  }));
  const measure = (words: string, kind: 'name' | 'value') =>
    textWidth(stage.sheet('top'), words, kind === 'name' ? NAME : VALUE);
  return placeMarks(wishes, size, room, { far: view.k <= DOTS_TO, measure }).map(placed => ({
    placed,
    ...marks.get(placed.id)!
  }));
}
export function paint(stage: Stage): void {
  const { view, size } = stage;
  const isDark = isDarkMap();
  const tool = openTool();
  setView(stage.bounds(OUTSIDE), stage.busy || isFlying());
  paintSheets(stage, isDark);

  /* what the open pane adds takes its room first, then launches, other marks, numbers and names */
  const room = new Room(blocked);
  const added = placeExtras(stage, room, tool?.marks?.() ?? []);
  const inView = updateLaunches(stage);
  if (S.map.launches) lookAhead(inView.some(({ look }) => look.call.waiting));
  const open = S.pane === 'launch' || (isWide() && !S.pane) ? S.site?.id : undefined;
  const launches = placeLaunches(stage, room, inView, open);
  const pins = launches.map(({ placed }) => placed);
  const others = placeExtras(stage, room, [...stationMarks(stage, pins, room, isDark), ...standingMarks()]);
  renderInto(<Marks launches={launches} extras={[...others, ...added]} open={open} />, stage.marks);

  const top = stage.clear('top');
  if (isFlowing()) drawWindMarks(stage, top, isDark);
  drawPressure(stage, top, isDark, room);
  drawPeaks(stage, top, room);
  drawNumbers(stage, top, isDark, room);
  writeNames(top, stage.land?.names() ?? [], view.k, size, at => stage.at(...at), room, {
    dark: isDark,
    wordy: S.words,
    family: FONT,
    height: metres => U().height(metres)
  });
  tool?.over?.(stage, top);
}
