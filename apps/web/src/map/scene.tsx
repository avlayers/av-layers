/** One frame of the map, from the bottom up. The open pane adds to it with its tool (tools.ts). */
import { render as renderInto } from 'preact';
import {
  edges,
  freeAt,
  placeLabel,
  placeMarks,
  Room,
  textWidth,
  viewBounds,
  writeNames,
  type Parts,
  type Rect,
  type Stage
} from '@av/map';
import type { Pos, Spot } from '@av/pilot';
import { mapStyle, markFonts, type MapStyle } from '@av/tokens';
import { representative } from '../core/bars.ts';
import { endDraw } from '../core/feed.ts';
import { format } from '../core/format.ts';
import { lazyUntilLoaded, loaded } from '../core/lazy.ts';
import { isWide } from '../core/size.ts';
import { isDarkMap, openPlace, S, shownLayer } from '../core/state.ts';
import { isMapCovered, setView } from '../core/view.ts';
import { keepFocus } from '../parts/keepFocus.ts';
import { barHeight, isMapHidden } from '../parts/pane/index.ts';
import { lookAhead } from './ahead.ts';
import { isFlying } from './camera.ts';
import { drawColours } from './colours.ts';
import { coversNow } from './covers.ts';
import { fieldAt, sampleStep, textReader } from './fields.ts';
import { drawFlow } from './flow.ts';
import { updateLaunches, type Shown } from './launches.ts';
import { drawAirspace, drawConvergence, drawPressure } from './lines.ts';
import { Marks, type LaunchMark, type PlacedExtra } from './Marks.tsx';
import { drawNoData } from './nodata.ts';
import { drawShade } from './shade.ts';
import { standingMarks } from './standing.ts';
import { mapHour, openTool, toolsBelow, type Extra } from './tools.ts';
import { drawClouds, drawRain } from './weather.ts';
import { drawBarbs } from './windmarks.ts';

/** Pixels per unit: up to the first one marks are dots, from the second one on saved launches have names, from the third one on all. */
const DOTS_TO = 0.5;
const SAVED_FROM = 0.7;
const NAMES_FROM = 2.1;
/** Room for a mark other than a launch, and how far outside the screen it is still drawn, px. */
const EXTRA = 16;
const OUTSIDE = 40;
/** Launches this far outside of the free part of the map are also in view, so their marks slide in at the edge, px. */
const RIM = 10;

const square = (x: number, y: number, half: number): Rect => [x - half, y - half, x + half, y + half];

/** Texts that are off at first: the numbers of a layer, and the names of the airspace. */
const texts = lazyUntilLoaded(async () => {
  const [{ drawNumbers, drawPeaks }, { drawZoneNames }] = await Promise.all([
    import('./numbers.ts'),
    import('./zonenames.ts')
  ]);
  return { drawNumbers, drawPeaks, drawZoneNames };
});
const textsNow = () => loaded(texts);

/** Styles for what is on the land, and for what is on the coloured layer. */
function stylesNow(): { readonly onLand: MapStyle; readonly onColours: MapStyle } {
  const onLand = isDarkMap() ? mapStyle.dark : mapStyle.light;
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
  drawAirspace(stage);
  for (const tool of [...toolsBelow(), openTool()]) tool?.under?.(stage);
  drawConvergence(stage);
  const t = mapHour();
  if (S.map.cloud) drawClouds(stage, fieldAt('cover', t));
  if (S.map.rain) drawRain(stage, fieldAt('rain', t), fieldAt('storm', t));
  drawFlow(stage, onColours);
  if (!isFlowing()) drawBarbs(stage, 'lines', onColours);
  drawShade(stage, onLand);
}
/** Barbs are drawn above the trails, and without trails below everything else. */
const isFlowing = (): boolean => S.map.flow && S.map.wind;

/** A mark of a pane that is not open: it shows where something is, and has no action. */
const still = (extra: Extra): Extra => ({ ...extra, act: null, on: false, isBelow: true });
/** Places the marks other than launches. All of them take their room before the first label is placed. */
function placeExtras(stage: Stage, room: Room, extras: readonly Extra[]): readonly PlacedExtra[] {
  const { size } = stage;
  const seen = extras.flatMap(extra => {
    const [px, py] = stage.at(...extra.at);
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
/** The launch of the open pane, and the one whose hours the time bar has. */
interface Marked {
  readonly open: string | undefined;
  readonly bars: string | undefined;
}
function placeLaunches(stage: Stage, room: Room, all: readonly Shown[], { open, bars }: Marked): readonly LaunchMark[] {
  const { view, size } = stage;
  const shown = S.map.launches ? all : all.filter(({ spot }) => spot.id === openPlace(S)?.id);
  const layer = shownLayer();
  const valueAt = layer && textReader(layer);
  const saved = new Set(S.saved.map(({ id }) => id));
  const isNamed = ({ id }: Spot): boolean =>
    S.words || id === bars || view.k > NAMES_FROM || (view.k > SAVED_FROM && saved.has(id));
  const marks = new Map(
    shown.map(one => [one.spot.id, { shown: one, value: valueAt?.(one.assessment, one.spot) ?? null }])
  );
  const requests = [...marks.values()].map(({ shown: { spot, assessment }, value }) => {
    const [x, y] = stage.at(...spot.at);
    return {
      ...{ id: spot.id, x, y, name: spot.name },
      open: spot.id === open,
      named: isNamed(spot),
      blank: assessment.facts === null && !assessment.call.waiting,
      ...(value === null ? {} : { value })
    };
  });
  const measure = (words: string, kind: 'name' | 'value') => textWidth(stage.sheet('top'), words, markFonts[kind]);
  return placeMarks(requests, size, room, { isFar: view.k <= DOTS_TO, measure }).map(placed => ({
    placed,
    ...marks.get(placed.id)!
  }));
}
/** Whether a place is on the free part of the map. */
function isOn(stage: Stage, at: Pos): boolean {
  const [x, y] = stage.at(...at);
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
    has: at => isOn(stage, at)
  });
function drawAll(stage: Stage, parts: Parts, inView: readonly Shown[]): void {
  const { onLand, onColours } = stylesNow();
  const tool = openTool();
  if (parts === 'all') paintSheets(stage);

  /* room is given to the marks of the open pane first, then to launches, other marks, names and numbers */
  const room = new Room(coversNow());
  const below = toolsBelow().flatMap(one => one.marks?.() ?? []);
  const added = placeExtras(stage, room, [...below.map(still), ...(tool?.marks?.() ?? [])]);
  const used = S.pane;
  const marked = { open: used === 'launch' ? S.site?.id : undefined, bars: representative()?.id };
  const launches = placeLaunches(stage, room, inView, marked);
  const others = placeExtras(stage, room, standingMarks());
  const marks = <Marks launches={launches} extras={[...others, ...added]} {...marked} />;
  keepFocus(() => renderInto(marks, stage.marks));

  stage.clear('top');
  const top = stage.sheet('top');
  if (isFlowing()) drawBarbs(stage, 'top', onColours);
  drawPressure(stage, top, onLand, room);
  if (S.map.airspace) textsNow()?.drawZoneNames(stage, top, onLand, room);
  if (S.map.peaks) textsNow()?.drawPeaks(stage, top, room);
  writeNames(top, stage.land?.names() ?? [], stage, room, {
    style: onLand.names,
    wordy: S.words,
    height: metres => format().height(metres)
  });
  if (S.map.numbers) textsNow()?.drawNumbers(stage, top, onLand, room);
  for (const one of [...toolsBelow(), tool]) one?.over?.(stage, top, room);
}
export function paint(stage: Stage, parts: Parts): void {
  if (!isMapCovered() && !isMapHidden()) {
    drawAll(
      stage,
      parts,
      updateLaunches(at => isOn(stage, at))
    );
    lookAhead();
  }
  /* the 3D view is drawn after the map */
  if (parts === 'all' && !S.relief) endDraw();
}
