/**
 * The mountains from the side. What a flat map cannot show stands up in here: which slopes the sun is on, how high you can climb against the
 * ridges, what is above the fog, how airspace hangs over the valley, the line you fly. The eye button puts you on launch.
 */
import { render as renderInto } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Rect } from '@av/map';
import { ReliefView } from '@av/map/relief';
import { bearing } from '@av/pilot';
import { Loading, Svg } from '@av/ui';
import { showTime } from '../core/clockwork.ts';
import { onBeat, render } from '../core/frames.ts';
import { calm } from '../core/motion.ts';
import { act, define, sorry } from '../core/run.ts';
import { frame, isWide, onResize } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf, LAST_HOUR } from '../core/time.ts';
import { feed } from '../core/world.ts';
import { blockedBy } from '../map/blocked.ts';
import { mapStage } from '../map/MapView.tsx';
import { barHeight, covered, onCover } from '../parts/pane/index.ts';
import { subjectNow } from './aim.ts';
import { cloudSheet } from './clouds.ts';
import { flightLine, landingNow, landingOf, routeHours } from './plans.ts';
import { sceneNow } from './scene.ts';
import { Words } from './words/Words.tsx';

/** The picture goes on this far under the round corners of the pane, and is at least this high, px. */
const UNDER = 14;
const LEAST = 120;
/** The one view, made on the first use, and the sheet for words over it. */
let view: ReliefView | null = null;
let sheet: HTMLElement | null = null;
/** Turns the needle of the compass, while it is on the page. */
let turnNeedle: ((degrees: number) => void) | null = null;
const redraw = (): void => view?.redraw();

function sizeNow(): { readonly w: number; readonly h: number } {
  const map = sheet?.parentElement;
  if (isWide()) return { w: map?.clientWidth ?? frame.w, h: map?.clientHeight ?? frame.h };
  const [below, beside] = covered();
  return { w: frame.w - beside, h: Math.max(LEAST, frame.h - (S.tall ? barHeight() : below) + UNDER) };
}
/** Marks under the 3D picture are out of reach for the keyboard too. */
function coverMarks(is: boolean): void {
  const stage = mapStage();
  if (stage) stage.marks.inert = is;
}
const blocked = (): readonly Rect[] => (sheet ? blockedBy(sheet) : []);
function giveUp(why: string): void {
  S.relief = false;
  S.stand = false;
  sorry('cube', why);
}
const makeView = (): ReliefView =>
  new ReliefView({
    subject: subjectNow,
    scene(world) {
      return sceneNow(world, {
        yaw: view?.yaw ?? 0,
        isCovered: S.full !== null || S.tall,
        words(kit, marks, { bolts }) {
          if (!sheet) return;
          const words = { kit, marks, blocked: blocked(), landing: landingNow(), rider: view?.riding ?? null };
          renderInto(<Words {...words} towers={bolts} />, sheet);
        }
      });
    },
    size: sizeNow,
    clouds: cloudSheet,
    calm,
    flat: () => S.map,
    relief(box, cell) {
      const ground = feed().relief(box, cell);
      if (ground.state === 'ready') return ground.value;
      return ground.state === 'loading' ? 'coming' : 'lost';
    },
    lost: () => giveUp('The mountains did not load'),
    tap: ([x, y]) => act(`here:${x},${y}`),
    live: coverMarks,
    drawn: north => turnNeedle?.(Math.round(north))
  });
function Relief() {
  const box = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  useEffect(() => {
    view ??= makeView();
    const own = words.current!;
    sheet = own;
    onCover(redraw);
    onResize(redraw);
    if (view.works3d) view.show(box.current!);
    else giveUp('This phone cannot draw the mountains');
    const stop = onBeat(redraw);
    return () => {
      stop();
      coverMarks(false);
      sheet = null;
      renderInto(null, own);
    };
  }, []);
  useEffect(redraw);
  return (
    <div class="relief" ref={box}>
      <div class="map-marks" ref={words} />
      <Loading label="The mountains are loading" />
    </div>
  );
}
function Compass() {
  const [north, setNorth] = useState(0);
  useEffect(() => {
    turnNeedle = setNorth;
    return () => {
      turnNeedle = null;
    };
  }, []);
  return (
    <button class="fab" data-act="north" aria-label="Turn north up">
      <Svg
        of={`<svg width="26" height="26" viewBox="0 0 24 24"><g transform="rotate(${north} 12 12)"><path d="M12 2.500l4.500 9.500h-9z" fill="var(--wm-no)"/><path d="M12 21.500L7.500 12h9z" fill="currentColor" fill-opacity=".45"/></g></svg>`}
      />
    </button>
  );
}
export const reliefParts = { Relief, Compass };

function open(): void {
  S.relief = true;
  S.tall = false;
}
/** The picture tilts back down to the map, which goes on where it was. */
function leave(): void {
  S.stand = false;
  view?.leave(middle => {
    S.relief = false;
    const isPlan = S.pane === 'route' || S.pane === 'glide';
    if (middle && !isPlan) [S.map.x, S.map.y] = middle;
    render();
  });
}
/** A ride along a route and along a glide: how long it takes, ms, and how far behind the wing the eye is, km. */
const ROUTE_RIDE = { ms: 26_000, km: 1.7 };
const GLIDE_RIDE = { ms: 11_000, km: 0.95 };
/** Along the line behind the wing. On a route the hours go by with it, while its start stays where it was set. */
function ride(): void {
  const path = flightLine();
  if (!view || !path.length) return;
  const start = S.t;
  const hours = routeHours();
  const { ms, km } = hours ? ROUTE_RIDE : GLIDE_RIDE;
  view.ride(
    path.map(({ at: [x, y], z }) => [x, y, z] as const),
    ms,
    km,
    share => {
      const t = start + hours * share;
      if (S.t !== start) view?.stopRide();
      else if (hours && dayOf(t) === dayOf(start) && hourOf(t) <= LAST_HOUR) showTime(t);
    },
    () => showTime(null)
  );
}
define({
  relief: () => (S.relief ? leave() : open()),
  /** Onto launch, looking to where you would land. */
  stand() {
    const spot = S.site;
    if (!spot) return;
    S.stand = !S.stand;
    if (!S.stand) return;
    const landing = landingOf(spot);
    view?.face(landing ? bearing(spot.at, landing) : (spot.faces ?? 180));
  },
  north: () => view?.north(),
  ride: () => (view?.riding ? view.stopRide() : ride()),
  /** A mark that only tells. */
  none() {}
});
