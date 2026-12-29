/** The route on the map: its line in the colours of its verdicts, turnpoints to drag, and drawing by hand. */
import { valueOf } from '@av/feed';
import { trace, type MapDrag, type Stage } from '@av/map';
import { between, passingAt, simplified, wayReason, xNear, type Flight, type Pos } from '@av/pilot';
import { faiOverlay } from '@av/pilot/fai';
import { drawn } from '@av/tokens';
import { FAI_DASHES, faiPalette } from '@av/tokens/fai';
import { iconSvg, markSvg } from '@av/ui';
import { placeNow } from '../core/bars.ts';
import { format } from '../core/format.ts';
import { render } from '../core/frames.ts';
import { selectTurn } from '../core/routes.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { isSurfaceDark } from '../core/view.ts';
import { dragWing, wingMark } from '../map/ride.ts';
import { tool, type Extra } from '../map/tools.ts';
import { runsOf } from '../paint/runs.ts';
import { addPlace, addPoint, fromLaunch, hasSelection, pull, remember, settle, snapped } from './commands.ts';
import { selectedPlace, reasonAt, routeNow, wingNow } from './flight.ts';
import { ride } from './wing.ts';

/** Distance on the screen, px. */
const pixels = (a: Pos, b: Pos): number => Math.hypot(a[0] - b[0], a[1] - b[1]) * S.map.k;

/* ---- drags that change the line ---- */
/** Of a line drawn by hand: least distance of two points, and smaller bumps are straightened, px. */
const APART = 6;
const BUMP = 14;
/** A drag that changes the line, as one step for undo. */
function drag(lineTo: (at: Pos) => readonly Pos[], done: () => readonly Pos[]): MapDrag {
  return {
    move(to) {
      if (!S.route.isDragged) remember();
      S.route.isDragged = true;
      pull(lineTo(to));
      render();
    },
    end() {
      if (!S.route.isDragged) return;
      S.route.isDragged = false;
      settle(done());
      render();
    }
  };
}
/** Draws a new line by hand. */
function draw(from: Pos): MapDrag {
  const line: Pos[] = [from];
  return drag(
    to => {
      if (pixels(line.at(-1)!, to) > APART) line.push(to);
      return [...line];
    },
    () => {
      S.route.drawing = false;
      return fromLaunch(simplified(line, BUMP / S.map.k));
    }
  );
}
/** Moves a turnpoint between two parts of the line, snapping only the moved vertex. */
const dragBetween = (before: readonly Pos[], after: readonly Pos[]): MapDrag =>
  drag(
    to => [...before, to, ...after],
    () => {
      const moved = S.route.points[before.length];
      return moved ? [...before, snapped(moved), ...after] : S.route.points;
    }
  );

/* ---- the line ---- */
interface Look {
  readonly color: string;
  readonly width: number;
  readonly dash?: readonly number[];
}
function drawLine(
  stage: Stage,
  c: CanvasRenderingContext2D,
  points: readonly Pos[],
  { color, width, dash = [] }: Look
) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.setLineDash([...dash]);
  c.beginPath();
  const dx = points.length ? xNear(points[0]![0], stage.view.x) - points[0]![0] : 0;
  trace(
    c,
    points.map(([x, y]) => stage.at(x + dx, y))
  );
  c.stroke();
  c.setLineDash([]);
}
function drawFai(stage: Stage, points: readonly Pos[]): void {
  const [, , , rings] = faiOverlay(points);
  if (!rings.length) return;
  const c = stage.sheet('lines');
  const [halo, ...p] = faiPalette(isSurfaceDark());
  c.save();
  c.lineCap = 'round';
  c.lineJoin = 'round';
  rings.forEach((ring, i) => {
    if (!ring?.length) return;
    const col = p[i < 3 ? i : 3]!;
    const dx = xNear(ring[0]![0], stage.view.x) - ring[0]![0];
    c.beginPath();
    trace(
      c,
      ring.map(([x, y]) => stage.at(x + dx, y))
    );
    c.closePath();
    if (i < 4) {
      c.fillStyle = i < 3 ? `${col}${p[4]}` : p[5];
      c.fill();
    }
    c.setLineDash([...FAI_DASHES[i]!]);
    c.strokeStyle = halo;
    c.lineWidth = i > 3 ? 3.8 : 3.6;
    c.stroke();
    c.strokeStyle = i < 3 ? `${col}d9` : col;
    c.lineWidth = i > 3 ? 1.8 : 1.6;
    c.stroke();
  });
  c.restore();
}
/** In the colours of the verdicts, dashed where checks were not possible, and grey without a flight. */
function drawRoute(stage: Stage, points: readonly Pos[], flown: Flight | null): void {
  const c = stage.sheet('lines');
  const { width, haloWidth, dash } = drawn.route;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  drawLine(stage, c, points, { color: drawn.halo, width: haloWidth });
  if (!flown) {
    drawLine(stage, c, points, { color: drawn.verdict.unknown, width });
    return;
  }
  const { stretches } = flown;
  for (const { from, to, first } of runsOf(stretches, one => `${one.verdict}${one.soft}`)) {
    const line = [first.from, ...stretches.slice(from, to + 1).map(one => one.to)];
    drawLine(stage, c, line, { color: drawn.verdict[first.verdict], width, dash: first.soft ? dash : [] });
  }
}

/* ---- the marks ---- */
/** Turnpoints on the way have times from this scale on, px per unit. None has one if the wing with its own time is this close, px. */
const TIMES_FROM = 0.5;
const AT_WING = 48;
/** Legs longer than this have a handle in the middle, px. */
const LONG = 70;
/** Half the size of that handle, px. */
const MIDDLE = 9;
/** A route that ends this close to its start is closed, units. */
const CLOSED = 2;
/** Distance of the warning from a turnpoint, px. */
const BESIDE = 34;

function turnMark(i: number, flown: Flight | null, wing: Pos | null): Extra {
  const { points, selected } = S.route;
  const time = flown?.times[i];
  const clock = time === undefined ? null : format().clock(time);
  const act = points.length <= 1 && i === 0 ? null : `route-pick:${i}`;
  const base = { id: `turn-${i}`, at: points[i]!, kind: 'turn', act, on: selected === i } as const;
  if (i === 0) return { ...base, art: iconSvg('glide', 'sm'), name: 'Start' };
  const isLast = i === points.length - 1;
  const isFree = !wing || pixels(wing, base.at) > AT_WING;
  return {
    ...base,
    ...(isLast ? { art: iconSvg('flag', 'xs') } : { text: String(i) }),
    ...(clock !== null && isFree && (isLast || S.map.k > TIMES_FROM) ? { label: clock } : {}),
    name: `Turnpoint ${i}${clock === null ? '' : `, ${clock}`}`
  };
}
function turnMarks(flown: Flight | null): readonly Extra[] {
  const { points } = S.route;
  if (!points.length && S.page === 'xc')
    return [
      {
        id: 'xc-start',
        at: valueOf(placeNow())?.at ?? [S.map.x, S.map.y],
        kind: 'turn',
        act: null,
        on: false,
        art: iconSvg('glide', 'sm'),
        name: 'Start'
      }
    ];
  const last = points.length - 1;
  const [start, end] = [points[0], points[last]];
  const isClosed = last > 0 && Math.hypot(end![0] - start![0], end![1] - start![1]) < CLOSED;
  const wing = wingNow()?.at ?? null;
  return points.slice(0, isClosed ? last : undefined).map((_, i) => turnMark(i, flown, wing));
}
function middleMarks(): readonly Extra[] {
  const { points } = S.route;
  return points.slice(1).flatMap((to, i) => {
    const from = points[i]!;
    if (pixels(from, to) <= LONG) return [];
    const act = `route-bend:${i}`;
    return [
      { id: `middle-${i}`, at: between(from, to, 0.5), kind: 'middle', room: MIDDLE, act, name: 'Add turnpoint' }
    ];
  });
}
/** At the place that decides the verdict. A tap moves the wing there. */
function worstMark(flown: Flight): readonly Extra[] {
  const { worst } = flown;
  if (!worst || worst.verdict === 'ok') return [];
  const metres = reasonAt(flown, worst);
  const { at } = passingAt(flown, metres);
  const under = S.route.points.find(point => pixels(point, at) < BESIDE);
  const shift = under && ([-BESIDE - (at[0] - under[0]) * S.map.k, -(at[1] - under[1]) * S.map.k] as const);
  return [
    {
      id: 'worst',
      at,
      kind: 'note',
      ...(shift ? { shift } : {}),
      art: markSvg(worst.verdict, 'md', { soft: worst.soft }),
      act: `route-at:${Math.round(metres)}`,
      name: wayReason(worst)
    }
  ];
}

function wingMarks(): readonly Extra[] {
  const place = wingNow();
  if (!place) return [];
  const label = format().clock(place.t);
  return [wingMark({ at: place.at, label, act: 'route-pick:' }, label)];
}

tool('route', {
  tap(at) {
    const hasLine = S.route.points.length > 1;
    /* on a phone a page covers a part of the map, and a tap beside it only closes it; without a line the head asks for the tap */
    if (S.page && hasLine && !isWide()) S.page = null;
    else if (hasSelection()) selectTurn(null);
    else {
      const keepXc = !hasLine && S.page === 'xc';
      if (!hasLine && !keepXc) S.page = null;
      addPoint(at, keepXc);
    }
  },
  offer: { icon: 'route', label: 'Add turnpoint', take: addPlace },
  time: () => selectedPlace()?.t ?? null,
  /* while a route is laid the map stays where the pilot has put it */
  keeps: () => (S.page ? S.route.points : S.route.points.slice(-1)),
  take(mark, at) {
    if (S.route.drawing) return draw(at);
    if (mark === 'wing') return dragWing(S.route.points, ride);
    const [, kind, number] = /^(turn|middle)-(\d+)$/.exec(mark ?? '') ?? [];
    if (!kind) return null;
    const { points } = S.route;
    const index = Number(number);
    /* the handle in the middle of a leg becomes a new turnpoint */
    return dragBetween(points.slice(0, kind === 'turn' ? index : index + 1), points.slice(index + 1));
  },
  under(stage) {
    const { points } = S.route;
    if (points.length > 1) {
      drawFai(stage, points);
      drawRoute(stage, points, routeNow());
    }
  },
  marks() {
    const flown = routeNow();
    return [...turnMarks(flown), ...middleMarks(), ...(flown ? worstMark(flown) : []), ...wingMarks()];
  }
});
