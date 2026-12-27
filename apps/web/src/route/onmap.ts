/** The route on the map: its line in the colours of its verdicts, turnpoints to drag, and drawing by hand. */
import { trace, type MapDrag, type Stage } from '@av/map';
import { between, metresTo, passingAt, simplified, wayReason, type Flight, type Pos } from '@av/pilot';
import { drawn } from '@av/tokens';
import { iconSvg, markSvg } from '@av/ui';
import { format } from '../core/format.ts';
import { render } from '../core/frames.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { hourOf } from '../core/time.ts';
import { tool, type Extra } from '../map/tools.ts';
import { runsOf } from '../paint/runs.ts';
import { WING_MARK } from '../paint/wing.ts';
import { addPlace, addPoint, fromLaunch, hasSelection, pull, remember, select, settle } from './commands.ts';
import { selectedPlace, reasonAt, routeNow, wingNow } from './flight.ts';
import { moveWing } from './wing.ts';

/** Distance on the screen, px. */
const pixels = (a: Pos, b: Pos): number => Math.hypot(a[0] - b[0], a[1] - b[1]) * S.map.k;

/* ---- drags that change the line ---- */
/** Of a line drawn by hand: least distance of two points, and smaller bumps are straightened, px. */
const APART = 6;
const BUMP = 14;
/** A drag that changes the line. The route is worked out at its end. */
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
/** Moves a turnpoint between two parts of the line. */
const dragBetween = (before: readonly Pos[], after: readonly Pos[]): MapDrag =>
  drag(
    to => [...before, to, ...after],
    () => (before.length ? S.route.points : fromLaunch(S.route.points))
  );

/** Places on the line that are this close together are equally near to a finger, px. */
const EQUAL = 16;
/** Moves the wing along the line. */
const dragWing: MapDrag = {
  move(to) {
    const { points, along } = S.route;
    moveWing(metresTo(points, to, { metres: along ?? 0, within: EQUAL / S.map.k }));
  },
  end: render
};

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
  trace(
    c,
    points.map(at => stage.at(...at))
  );
  c.stroke();
  c.setLineDash([]);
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
/** Turnpoints have times from this scale on, px per unit, unless the wing with its own time is this close, px. */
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

function turnMark(i: number, flown: Flight | null): Extra {
  const { points, selected } = S.route;
  const time = flown?.times[i];
  const clock = time === undefined ? null : format().clock(hourOf(time));
  const base = { id: `turn-${i}`, at: points[i]!, kind: 'turn', act: `route-pick:${i}`, on: selected === i } as const;
  if (i === 0) return { ...base, art: iconSvg('glide', 'sm'), name: 'Start' };
  const isLast = i === points.length - 1;
  const wing = wingNow();
  const isFree = !wing || pixels(wing.at, base.at) > AT_WING;
  return {
    ...base,
    ...(isLast ? { art: iconSvg('flag', 'xs') } : { text: String(i) }),
    ...(clock !== null && isFree && S.map.k > TIMES_FROM ? { label: clock } : {}),
    name: `Turnpoint ${i}${clock === null ? '' : `, ${clock}`}`
  };
}
function turnMarks(flown: Flight | null): readonly Extra[] {
  const { points } = S.route;
  const last = points.length - 1;
  const [start, end] = [points[0], points[last]];
  const isClosed = last > 0 && Math.hypot(end![0] - start![0], end![1] - start![1]) < CLOSED;
  return points.slice(0, isClosed ? last : undefined).map((_, i) => turnMark(i, flown));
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

/** Where the wing was moved to. */
function wingMark(): readonly Extra[] {
  const place = wingNow();
  if (!place) return [];
  const clock = format().clock(hourOf(place.t));
  return [
    {
      id: 'wing',
      at: place.at,
      kind: 'wing',
      art: WING_MARK,
      label: clock,
      act: 'route-pick:',
      name: `Position, ${clock}`
    }
  ];
}

tool('route', {
  tap(at) {
    const hasLine = S.route.points.length > 1;
    /* on a phone a page covers a part of the map, and a tap beside it only closes it; without a line the head asks for the tap */
    if (S.page && hasLine && !isWide()) S.page = null;
    else if (hasSelection()) select(null);
    else {
      if (!hasLine) S.page = null;
      addPoint(at);
    }
  },
  offer: { icon: 'route', label: 'Add turnpoint', take: addPlace },
  time: () => selectedPlace()?.t ?? null,
  keeps: () => S.route.points,
  take(mark, at) {
    if (S.route.drawing) return draw(at);
    if (mark === 'wing') return dragWing;
    const [, kind, number] = /^(turn|middle)-(\d+)$/.exec(mark ?? '') ?? [];
    if (!kind) return null;
    const { points } = S.route;
    const index = Number(number);
    /* the handle in the middle of a leg becomes a new turnpoint */
    return dragBetween(points.slice(0, kind === 'turn' ? index : index + 1), points.slice(index + 1));
  },
  under(stage) {
    const { points } = S.route;
    if (points.length > 1) drawRoute(stage, points, routeNow());
  },
  marks() {
    const flown = routeNow();
    return [...turnMarks(flown), ...middleMarks(), ...(flown ? worstMark(flown) : []), ...wingMark()];
  }
});
