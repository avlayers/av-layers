/** Date-line regressions: dragging/drawing/snapping across ±180°, launches & hit-testing, far-side glide, and camera wraps. */
import { describe, expect, it, onTestFinished } from 'vitest';
import { mapReading, ready, type Feed } from '@av/feed';
import { Room, toScreen, WHOLE_WORLD, type Stage } from '@av/map';
import {
  bareSpot,
  isInBox,
  latLon,
  lengthOf,
  routeLine,
  WORLD,
  xNear,
  xy,
  type Box,
  type Pos,
  type Spot
} from '@av/pilot';
import { representative } from '../src/core/bars.ts';
import { launchOfTurnpoint } from '../src/core/placeat.ts';
import { S } from '../src/core/state.ts';
import { setView, viewArea } from '../src/core/view.ts';
import { glideStart } from '../src/glide/start.ts';
import { flyTo, inSight, setScreen } from '../src/map/camera.ts';
import { sampleStep } from '../src/map/fields.ts';
import { updateLaunches } from '../src/map/launches.ts';
import { placeLaunches } from '../src/map/launchmarks.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { publishView } from '../src/map/scene.tsx';
import { openTool } from '../src/map/tools.ts';
import { launchNear } from '../src/places/known.ts';
import { changed, DESKTOP, feed, go, NOON, open, pass, resize, settle, use } from './app.ts';

const LAT = 65.9;
const [, Y] = xy(LAT, 179.9);
const makeLaunch = (id: string, name: string, lon: number): Spot => ({
  ...bareSpot({ id, name, area: 'Chukotka', lat: LAT, lon, kind: 'launch', alt: 520 }),
  sectors: [2, 2, 2, 2, 2, 2, 2, 2],
  guessed: false
});
const WEST_LAUNCH = makeLaunch('w-launch', 'Anadyr West', 179.9);
const EAST_LAUNCH = makeLaunch('e-launch', 'Bering East', -179.9);

function dateLineFeed(launches: readonly Spot[] = [WEST_LAUNCH, EAST_LAUNCH]): Feed {
  const samplePlace = { lat: 47.1451, lon: 11.3078 };
  const sampleAt = xy(47.1451, 11.3078);
  const baseWeek = feed.week(samplePlace, { model: null });
  const baseAlong = feed.along([sampleAt, xy(47.2, 11.35)], { model: null }, feed.clock(samplePlace).ms(NOON));
  return changed({
    launches: (box: Box) => {
      const mid = (box[0] + box[2]) / 2;
      return ready(launches.filter(({ at }) => isInBox(box, [xNear(at[0], mid), at[1]])));
    },
    relief: (box: Box) =>
      ready({
        at: (x: number, y: number) => (isInBox(box, [x, y]) ? 520 : null),
        step: 30,
        finest: true
      }),
    airspace: () => ready([]),
    week: () => baseWeek,
    along: () => mapReading(baseAlong, along => ({ at: (_at: Pos, ms: number) => along.at(sampleAt, ms) })),
    hoursAt: (places, ms, choice) =>
      feed.hoursAt(
        places.map(() => samplePlace),
        ms,
        choice
      ),
    launchHours: () => ready(new Map())
  });
}

function setWorldScreen(size = { ...DESKTOP, below: 0 }): void {
  const stage = mapStage()!;
  const land = stage.land as { range: typeof WHOLE_WORLD } | null;
  const prev = land?.range;
  if (land) land.range = WHOLE_WORLD;
  onTestFinished(() => {
    if (land && prev) land.range = prev;
    setScreen({
      get size() {
        return stage.size;
      },
      get range() {
        return stage.range;
      },
      redraw: () => stage.redraw()
    });
    /* The shared page would otherwise sample every subsequent raster at step 1. */
    publishView(stage);
    expect(viewArea().step).toBe(sampleStep(stage));
  });
  setScreen({ size, range: WHOLE_WORLD, redraw() {} });
  setView('map', {
    get box(): Box {
      const hw = size.w / 2 / S.map.k;
      const hh = size.h / 2 / S.map.k;
      return [S.map.x - hw, S.map.y - hh, S.map.x + hw, S.map.y + hh];
    },
    get whole(): Box {
      return this.box;
    },
    step: 1,
    get scale() {
      return S.map.k;
    },
    north: 0,
    isMoving: false,
    isDark: false,
    isSurfaceDark: false,
    has: at => {
      const [px, py] = toScreen(S.map, size, xNear(at[0], S.map.x), at[1]);
      return px > -10 && px < size.w + 10 && py > 4 && py < size.h + 10;
    }
  });
}

describe('date-line map, drag, launch, glide, and camera regressions', () => {
  it('keeps TP0 drag across ±180°, freehand draw in adjacent copies, and launch-snapping on screen', async () => {
    resize(DESKTOP);
    await open('route');
    use(dateLineFeed());
    setWorldScreen();
    await settle();

    /* 1. Drag TP0 east across x = WORLD: mid-drag stays in camera copy, release canonicalizes + shifts S.map.x */
    const startLine = routeLine([
      { lat: LAT, lon: 179.9 },
      { lat: LAT, lon: -179.9 }
    ]);
    S.route.points = startLine;
    Object.assign(S.map, { x: WORLD, y: Y, k: 2 });
    const dragEast = openTool()!.take!('turn-0', startLine[0]!)!;
    const overEast: Pos = [WORLD + 40, Y];
    const [pxBefore] = toScreen(S.map, { ...DESKTOP, below: 0 }, ...overEast);
    dragEast.move(overEast);
    expect(S.route.points[0]![0]).toBeCloseTo(WORLD + 40, 4);
    dragEast.end?.();
    expect(S.route.points[0]![0]).toBeCloseTo(40, 4);
    expect(S.map.x).toBeCloseTo(0, 4);
    const [pxAfter] = toScreen(S.map, { ...DESKTOP, below: 0 }, ...S.route.points[0]!);
    expect(pxAfter).toBeCloseTo(pxBefore, 3);
    expect(inSight(S.route.points[0]!)).toBe(true);

    /* 2. Drag TP0 west across x = 0: mid-drag stays negative, release canonicalizes + shifts S.map.x by +WORLD */
    const dragWest = openTool()!.take!('turn-0', S.route.points[0]!)!;
    const overWest: Pos = [-60, Y];
    dragWest.move(overWest);
    expect(S.route.points[0]![0]).toBeCloseTo(-60, 4);
    dragWest.end?.();
    expect(S.route.points[0]![0]).toBeCloseTo(WORLD - 60, 4);
    expect(S.map.x).toBeCloseTo(WORLD, 4);

    /* 3. Freehand draw started at x >= WORLD and at x < 0 stays under cursor then shifts cleanly on release */
    for (const [label, originX, expectMapX] of [
      ['east copy (x >= WORLD)', WORLD + 500, 500],
      ['west copy (x < 0)', -500, WORLD - 500]
    ] as const) {
      await go('route-clear', 'route-draw');
      Object.assign(S.map, { x: originX, y: Y, k: 2 });
      const stroke = openTool()!.take!(null, [originX, Y])!;
      stroke.move([originX + 40, Y]);
      expect(S.route.points[0]![0], label).toBeCloseTo(originX, 4);
      stroke.end?.();
      expect(S.route.points[0]![0] >= 0 && S.route.points[0]![0] < WORLD, label).toBe(true);
      expect(S.map.x, label).toBeCloseTo(expectMapX, 4);
      expect(lengthOf(S.route.points), label).toBeLessThan(10_000);
    }

    /* 4. Launch-snapping points[0] in a non-canonical world copy keeps S.map.x aligned with canonicalized start */
    await go('route-clear');
    Object.assign(S.map, { x: WORLD, y: Y, k: 2 });
    updateLaunches(at => {
      const [px] = toScreen(S.map, { ...DESKTOP, below: 0 }, xNear(at[0], S.map.x), at[1]);
      return px > 0 && px < DESKTOP.w;
    });
    const nearEastInCopy1: Pos = [WORLD + EAST_LAUNCH.at[0] + 0.5, Y];
    await go(`tap:${nearEastInCopy1.join()}`);
    expect(S.route.points).toHaveLength(1);
    expect(S.route.points[0]![0]).toBeCloseTo(EAST_LAUNCH.at[0], 6);
    expect(S.route.points[0]![1]).toBe(EAST_LAUNCH.at[1]);
    expect(S.map.x).toBeCloseTo(0, 4);
    expect(inSight(S.route.points[0]!)).toBe(true);
  });

  it('keeps launches visible, hit-testable, and representative at view.x = WORLD, 0, and WORLD + 500', async () => {
    resize(DESKTOP);
    await open();
    use(dateLineFeed());
    setWorldScreen();
    await settle();

    const size = { ...DESKTOP, below: 0 };
    const mockStage = () =>
      ({
        view: S.map,
        size,
        at: (x: number, y: number) => toScreen(S.map, size, x, y),
        sheet: () => ({ measureText: (t: string) => ({ width: t.length * 7 }), font: '' })
      }) as unknown as Stage;

    for (const vx of [WORLD, 0, WORLD + 500]) {
      Object.assign(S.map, { x: vx, y: Y, k: 1 });
      const shown = updateLaunches(at => {
        const [px] = toScreen(S.map, size, xNear(at[0], S.map.x), at[1]);
        return px > 0 && px < size.w;
      });
      expect(shown.map(({ spot }) => spot.name).sort(), `view.x=${vx}`).toEqual(['Anadyr West', 'Bering East']);
      const placed = placeLaunches(mockStage(), new Room(), shown);
      expect(placed, `placed at view.x=${vx}`).toHaveLength(2);
      for (const mark of placed) {
        expect(mark.placed.x > 0 && mark.placed.x < size.w, `mark ${mark.spot.name} at view.x=${vx}`).toBe(true);
      }
      const eastInView: Pos = [xNear(EAST_LAUNCH.at[0], vx), Y];
      const westInView: Pos = [xNear(WEST_LAUNCH.at[0], vx), Y];
      expect(launchNear(eastInView)?.id, `hit east at view.x=${vx}`).toBe(EAST_LAUNCH.id);
      expect(launchNear(westInView)?.id, `hit west at view.x=${vx}`).toBe(WEST_LAUNCH.id);
      expect(launchOfTurnpoint(eastInView)).toMatchObject({ state: 'ready', value: { id: EAST_LAUNCH.id } });
      expect(representative()?.id, `representative at view.x=${vx}`).toBeDefined();
    }
  });

  it('starts a glide cleanly from a far-side turnpoint at x > WORLD and x < 0 without hanging blank', async () => {
    resize(DESKTOP);
    await open('route');
    use(dateLineFeed([]));
    setWorldScreen();
    await settle();

    for (const [label, places] of [
      [
        'eastbound far side (x > WORLD)',
        [
          { lat: LAT, lon: 179.9 },
          { lat: LAT, lon: -179.9 }
        ]
      ],
      [
        'westbound far side (x < 0)',
        [
          { lat: LAT, lon: -179.9 },
          { lat: LAT, lon: 179.9 }
        ]
      ]
    ] as const) {
      await go('route');
      S.route.points = routeLine(places);
      await go('route-pick:1', 'route-glide');
      await settle();
      expect(S.pane, label).toBe('glide');
      expect(S.glide.from!.at[0] >= 0 && S.glide.from!.at[0] < WORLD, label).toBe(true);
      expect(latLon(S.glide.from!.at).lon, label).toBeCloseTo(places[1]!.lon, 5);
      const started = glideStart();
      expect(started, label).not.toBeNull();
      expect(started!.ground, label).toBe(520);
    }
  });

  it('wraps camera animations across equivalent world copies without a 360° sweep', async () => {
    resize(DESKTOP);
    await open();
    use(dateLineFeed());
    setWorldScreen();
    S.still = false;
    const farInCopy1: Pos = [WORLD + EAST_LAUNCH.at[0], Y];
    Object.assign(S.map, { x: farInCopy1[0], y: Y, k: 2 });
    expect(inSight(EAST_LAUNCH.at)).toBe(true);

    const seenX: number[] = [];
    flyTo(EAST_LAUNCH.at, 2);
    for (let i = 0; i < 20; i++) {
      await pass(25);
      seenX.push(S.map.x);
    }
    /* Every animation frame stays near EAST_LAUNCH.at[0], never sweeping through WORLD / 2 */
    for (const x of seenX) expect(Math.abs(x - EAST_LAUNCH.at[0])).toBeLessThan(100);
    expect(S.map.x).toBeCloseTo(EAST_LAUNCH.at[0], 2);
  });
});
