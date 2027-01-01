/** One frame of the map, from the bottom up. The open pane adds to it with its tool (tools.ts). */
import { render as renderInto } from 'preact';
import { valueOf } from '@av/feed';
import {
  edges,
  freeAt,
  placeLabel,
  Room,
  textWidth,
  viewBounds,
  writeNames,
  type Parts,
  type Rect,
  type Stage
} from '@av/map';
import { xNear, type Pos } from '@av/pilot';
import {
  endDraw,
  format,
  isMapCovered,
  isSavingData,
  isWide,
  lazy,
  lazyUntilLoaded,
  loaded,
  paceHours,
  render,
  S,
  setView,
  shownLayer
} from '@av/state';
import { mapStyle, markFonts, type MapStyle } from '@av/tokens';
import { keepFocus } from '../parts/keepFocus.ts';
import { barHeight, isMapHidden } from '../parts/pane/index.ts';
import { isFlying } from './camera.ts';
import { drawColours } from './colours.ts';
import { coversNow } from './covers.ts';
import { fieldAt, layerAt, sampleStep, xcHour } from './fields.ts';
import { drawFlow } from './flow.ts';
import { drawSmallLaunches, placeLaunches } from './launchmarks.ts';
import { updateLaunches, type Shown } from './launches.ts';
import { drawAirspace, drawConvergence } from './lines.ts';
import { Marks, type PlacedExtra } from './Marks.tsx';
import { isScreenLoading, playWind } from './loading.ts';
import { drawNoData } from './nodata.ts';
import { isDarkMap, landNow } from '../paint/look.ts';
import { drawShade } from './shade.ts';
import { standingMarks } from './standing.ts';
import { mapHour, openTool, toolsBelow, type Extra } from './tools.ts';
import { drawClouds, drawRain } from './weather.ts';

/** Room for a mark other than a launch, and how far outside the screen it is still drawn, px. */
const EXTRA = 16;
const OUTSIDE = 40;
/** Launches this far outside of the free part of the map are also in view, so their marks slide in at the edge, px. */
const RIM = 10;

const square = (x: number, y: number, half: number): Rect => [x - half, y - half, x + half, y + half];

const onDemand = lazyUntilLoaded(() => import('./ondemand.ts').then(({ ON_DEMAND }) => ON_DEMAND));
const xcOverlays = lazyUntilLoaded(() => import('./xc.ts').then(({ XC_OVERLAYS }) => XC_OVERLAYS));
/* nothing loads ahead before the screen has, so the start does not wait for it; a failure is tried again a minute later */
const ahead = lazy(() => import('./ahead.ts').then(part => part.lookAhead));
function lookAhead(): void {
  if (ahead.value) return ahead.value();
  if (ahead.isLoading || isSavingData() || isScreenLoading()) return;
  ahead.isLoading = true;
  ahead.load().then(
    look => {
      ahead.value = look;
      render();
    },
    () =>
      setTimeout(() => {
        ahead.isLoading = false;
      }, 60_000)
  );
}
const drawingsIf = (isWanted: boolean) => (isWanted ? loaded(onDemand) : null);

/** Styles for what is on the land, and for what is on the coloured layer. */
function stylesNow(): { readonly onLand: MapStyle; readonly onColours: MapStyle } {
  const onLand = landNow().ink ?? (isDarkMap() ? mapStyle.dark : mapStyle.light);
  return { onLand, onColours: shownLayer() ? mapStyle.dark : onLand };
}
function paintSheets(stage: Stage): void {
  const layer = shownLayer();
  const { onLand, onColours } = stylesNow();
  stage.el.style.setProperty('--fade', String(S.map.opacity));
  stage.clear('colours');
  if (layer) drawColours(stage, layer);

  stage.clear('lines');
  drawNoData(stage);
  const xcField = layer === 'xc' ? valueOf(layerAt('xc', xcHour())) : null;
  if (xcField) loaded(xcOverlays)?.drawXcHazard(stage, xcField, onLand);
  drawAirspace(stage);
  for (const tool of [...toolsBelow(), openTool()]) tool?.under?.(stage);
  drawConvergence(stage);
  const t = mapHour();
  if (S.map.cloud) drawClouds(stage, fieldAt('cover', t));
  if (S.map.rain) drawRain(stage, fieldAt('rain', t), fieldAt('storm', t));
  drawFlow(stage, onColours);
  if (xcField) loaded(xcOverlays)?.drawXcArrows(stage, xcField);
  drawingsIf(hasBarbs() && !barbsOnTop())?.drawBarbs(stage, 'lines', onColours);
  drawShade(stage, onLand);
}
const hasBarbs = (): boolean => S.map.marks && S.map.wind;
/** Draw above trails. Labelled barbs follow panes on label-only redraws. */
const barbsOnTop = (): boolean => S.map.flow || S.map.speeds;

/** A mark of a pane that is not open: it shows where something is, and has no action. */
const still = (extra: Extra): Extra => ({ ...extra, act: null, on: false, isBelow: true });
/** Places the marks other than launches. All of them take their room before the first label is placed. */
function placeExtras(stage: Stage, room: Room, extras: readonly Extra[]): readonly PlacedExtra[] {
  const { size } = stage;
  const seen = extras.flatMap(extra => {
    const [px, py] = stage.at(xNear(extra.at[0], stage.view.x), extra.at[1]);
    const [dx, dy] = extra.shift ?? [0, 0];
    const [x, y] = [px + dx, py + dy];
    const isIn = x >= -OUTSIDE && y >= -OUTSIDE && x <= size.w + OUTSIDE && y <= size.h + OUTSIDE;
    return isIn ? [{ extra, x, y }] : [];
  });
  for (const { extra, x, y } of seen) if (extra.room !== 0) room.take(square(x, y, extra.room ?? EXTRA));
  return seen.map(({ extra, x, y }) => {
    const { label, on: ring = false } = extra;
    if (!label) return { extra, x, y, label: null };
    const wide = textWidth(stage.sheet('top'), label, markFonts.label) + 6;
    return { extra, x, y, label: placeLabel({ x, y, wide, ring }, size, room) };
  });
}
/** Whether a place is on the free part of the map. */
function isOn(stage: Stage, at: Pos): boolean {
  const [x, y] = stage.at(xNear(at[0], stage.view.x), at[1]);
  const [from, to] = freeAt(stage.size, y);
  const [, floor] = edges(stage.size);
  return x > from - RIM && x < to + RIM && y > 4 && y < floor + RIM;
}
/** What of the land is on the screen, at any moment. */
export const publishView = (stage: Stage): void =>
  setView('map', {
    get box() {
      return stage.bounds(OUTSIDE);
    },
    get whole() {
      const { w, h } = stage.size;
      return viewBounds(stage.view, { w, h, below: isWide() ? 0 : barHeight() });
    },
    get step() {
      return sampleStep(stage);
    },
    get scale() {
      return stage.view.k;
    },
    north: 0,
    get isMoving() {
      return stage.busy || isFlying();
    },
    get isDark() {
      return isDarkMap();
    },
    get isSurfaceDark() {
      return isDarkMap();
    },
    has: at => isOn(stage, at)
  });
function drawAll(stage: Stage, parts: Parts, inView: readonly Shown[]): void {
  const styles = stylesNow();
  const { onLand, onColours } = styles;
  const tool = openTool();
  if (parts === 'all') paintSheets(stage);

  /* room is given to the marks of the open pane first, then to launches, other marks, names and numbers */
  const room = new Room(coversNow());
  const below = toolsBelow().flatMap(one => one.marks?.() ?? []);
  const added = placeExtras(stage, room, [...below.map(still), ...(tool?.marks?.() ?? [])]);
  const launches = placeLaunches(stage, room, inView);
  const buttons = launches.filter(({ placed }) => placed.form !== 'small');
  const small = launches.filter(({ placed }) => placed.form === 'small');
  const others = placeExtras(stage, room, standingMarks());
  const marks = <Marks launches={buttons} extras={[...others, ...added]} />;
  keepFocus(() => renderInto(marks, stage.marks));

  stage.clear('top');
  const top = stage.sheet('top');
  const barbs = drawingsIf(hasBarbs() && barbsOnTop())?.drawBarbs(stage, 'top', onColours);
  drawSmallLaunches(top, small, barbs ? room : undefined);
  drawingsIf(S.map.pressure)?.drawPressure(stage, top, onLand, room);
  drawingsIf(S.map.airspace)?.drawZoneNames(stage, top, onLand, room);
  drawingsIf(S.map.peaks)?.drawPeaks(stage, top, room);
  writeNames(top, stage.land?.names() ?? [], stage, room, {
    style: onLand.names,
    wordy: S.words,
    height: metres => format().height(metres)
  });
  drawingsIf(S.map.numbers || !!barbs)?.drawNumbers(stage, room, styles, barbs);
  for (const one of [...toolsBelow(), tool]) one?.over?.(stage, top, room);
}
const drawn = new Set<() => void>();
/** Calls back after each drawing of the map, as it pans or zooms too. Returns a function that stops it. */
export function onDrawn(follow: () => void): () => void {
  drawn.add(follow);
  return () => drawn.delete(follow);
}
export function paint(stage: Stage, parts: Parts): void {
  if (!isMapCovered() && !isMapHidden()) {
    drawAll(
      stage,
      parts,
      updateLaunches(at => isOn(stage, at))
    );
    if (!paceHours(playWind)) lookAhead();
  }
  /* the 3D view is drawn after the map */
  if (parts === 'all' && S.relief !== 'open') endDraw();
  for (const follow of drawn) follow();
}
