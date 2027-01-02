/** Weather signs stay aligned when panes resize, and peaks recompute when the shown metric changes mid-gesture. */
import { describe, expect, it, vi } from 'vitest';
import { mapReading, ready, type Field } from '@av/feed';
import { Stage, WHOLE_WORLD } from '@av/map';
import { kmh, xy } from '@av/pilot';
import { perObject } from '@av/air/cache';
import { RULES } from '@av/air';
import { S } from '@av/state/testing';
import { drawn } from '@av/tokens';
import { mapStage } from '../src/map/stage.ts';
import { drawClouds, drawRain } from '../src/map/weather.ts';
import { changed, feed, FROM, open, settle, use } from './app.ts';
import { inkOn } from './pens.ts';

function stageAt(lat: number): { readonly stage: Stage; readonly c: CanvasRenderingContext2D } {
  const [x, y] = xy(lat, 11);
  const hands = { tap() {}, longPress() {}, pressMark() {}, isStill: () => true };
  const stage = new Stage({ x, y, k: 1 }, hands, () => {});
  stage.size = { w: 400, h: 400, below: 0, beside: 0 };
  return { stage, c: stage.sheet('lines') };
}

describe('weather signs on pane resize', () => {
  it('shift clouds, rain streaks, and storm signs when below or beside changes', () => {
    const { stage, c } = stageAt(47);
    const { x: cx, y: cy } = stage.view;
    const near = (x: number, y: number): boolean => Math.hypot(x - cx, y - cy) < 90;
    const cover = ready<Field>({ at: (x, y) => (near(x, y) ? 1 : 0), from: FROM });
    const rain = ready<Field>({ at: (x, y) => (near(x, y) ? 4 : 0), from: FROM });
    const storm = ready<Field>({ at: (x, y) => (Math.hypot(x - cx, y - cy) < 12 ? 2 : 0), from: FROM });
    const drawAll = () => {
      c.clearRect(0, 0, 400, 400);
      drawClouds(stage, cover);
      drawRain(stage, rain, storm);
      const ink = inkOn(c.canvas);
      const pointOf = (predicate: (one: (typeof ink)[number]) => boolean) => ink.find(predicate)!.points[0]!;
      return {
        cloud: pointOf(one => one.kind === 'fill' && one.color === drawn.cloud.fill),
        rain: pointOf(
          one => one.kind === 'stroke' && (one.color === drawn.rain.near.color || one.color === drawn.rain.far.color)
        ),
        storm: pointOf(one => one.kind === 'fill' && one.color === drawn.storm.bolt)
      };
    };
    const before = drawAll();
    stage.cover({ below: 200, beside: 120 });
    const after = drawAll();
    for (const kind of ['cloud', 'rain', 'storm'] as const) {
      expect(after[kind][0] - before[kind][0], `${kind} x`).toBeCloseTo(-60, 4);
      expect(after[kind][1] - before[kind][1], `${kind} y`).toBeCloseTo(-100, 4);
    }
  });
});

type Point = readonly [number, number];
const hasNear = (list: readonly Point[], [x, y]: Point): boolean =>
  list.some(([bx, by]) => Math.hypot(bx - x, by - y) < 1);
function countBoltChanges(
  prev: readonly Point[],
  next: readonly Point[],
  dx: number,
  inside: (at: Point) => boolean
): number {
  let changes = 0;
  for (const [px, py] of prev) {
    const shifted: Point = [px + dx, py];
    if (inside(shifted) && !hasNear(next, shifted)) changes++;
  }
  for (const [px, py] of next) {
    const before: Point = [px - dx, py];
    if (inside([px, py]) && inside(before) && !hasNear(prev, before)) changes++;
  }
  return changes;
}

describe('weather signs during a drag', () => {
  it('keep rain and storm signs without reading their fields during a 50 px drag', async () => {
    let reads = 0;
    const counted = perObject((field: Field) => ({
      ...field,
      at(...at: Parameters<Field['at']>) {
        reads++;
        return field.at(...at);
      }
    }));
    use(
      changed({
        field: (id, ...how) => {
          const reading = feed.field(id, ...how);
          return id === 'rain' || id === 'storm' ? mapReading(reading, counted) : reading;
        }
      })
    );
    await open();
    Object.assign(S.map, { rain: true, launches: false });
    await settle();
    expect(reads).toBeGreaterThan(0);
    const before = reads;
    const stage = mapStage()!;
    for (let n = 0; n < 50; n++) {
      stage.drag(1, 0);
      stage.draw('all');
    }
    expect(reads - before).toBe(0);
  });
  it('keep storm signs well inside the map while dragging across a storm band', async () => {
    await open();
    const { x: cx, k } = S.map;
    const band = ready<Field>({ at: x => (Math.abs(x - cx) < 400 / k ? 2 : 0), from: FROM });
    const dry = ready<Field>({ at: () => 0, from: FROM });
    use(
      changed({
        field: (id, ...how) => {
          if (id === 'storm') return band;
          if (id === 'rain') return dry;
          return feed.field(id, ...how);
        }
      })
    );
    await open();
    Object.assign(S.map, { rain: true, launches: false });
    await settle();
    const stage = mapStage()!;
    const range = vi.spyOn(stage, 'range', 'get').mockReturnValue(WHOLE_WORLD);
    try {
      const { w, h } = stage.size;
      const inside = ([px, py]: Point): boolean => px > 40 && px < w - 40 && py > 40 && py < h - 40;
      const bolts = (): readonly Point[] =>
        inkOn(stage.sheet('lines').canvas)
          .filter(({ kind, color }) => kind === 'fill' && color === drawn.storm.bolt)
          .map(({ points }) => points[0]!);
      let prev = bolts();
      expect(prev.filter(inside).length).toBeGreaterThan(0);
      let changes = 0;
      for (let n = 0; n < 100; n++) {
        stage.drag(3, 0);
        stage.draw('all');
        const next = bolts();
        changes += countBoltChanges(prev, next, 3, inside);
        prev = next;
      }
      expect(changes).toBe(0);
    } finally {
      range.mockRestore();
    }
  });
  it('replaces a carried-over dry-lightning fringe when a severe storm core enters on a drag', async () => {
    await open();
    const stage = mapStage()!;
    const { x: cx, y: cy, k } = stage.view;
    const right = stage.bounds()[2];
    const fringe = right + 150 / k;
    const core = right + 205 / k;
    const half = 20 / k;
    const storm = ready<Field>({
      at: (x, y) => {
        if (Math.abs(y - cy) > half) return 0;
        if (Math.abs(x - core) <= half) return RULES.stormOver;
        if (Math.abs(x - fringe) <= half) return RULES.stormDry;
        return 0;
      },
      from: FROM
    });
    const dry = ready<Field>({ at: () => 0, from: FROM });
    use(
      changed({
        field: (id, ...how) => {
          if (id === 'storm') return storm;
          if (id === 'rain') return dry;
          return feed.field(id, ...how);
        }
      })
    );
    Object.assign(S.map, { x: cx, y: cy, k, rain: true, launches: false });
    await settle();
    const range = vi.spyOn(stage, 'range', 'get').mockReturnValue(WHOLE_WORLD);
    try {
      for (let n = 0; n < 100; n++) {
        stage.drag(-3, 0);
        stage.draw('all');
      }
      const severe = inkOn(stage.sheet('lines').canvas).filter(
        ({ kind, color }) => kind === 'fill' && color === drawn.storm.severe
      );
      expect(severe.length).toBeGreaterThan(0);
    } finally {
      range.mockRestore();
    }
  });
});

describe('peaks during scrub or pan', () => {
  it('recompute on layer, model, altitude, wind-height, and XC switches even while scrubbing or panning', async () => {
    await open();
    const { x } = S.map;
    const peakTexts = (): readonly string[] =>
      inkOn(mapStage()!.sheet('top').canvas).flatMap(ink =>
        ink.kind === 'text' && (ink.color === drawn.peak.paper || ink.color === drawn.peak.ink) && ink.text
          ? [ink.text]
          : []
      );
    const source = changed({
      field: (id, ms, box, choice, step) => {
        if (id === 'top') {
          const base = choice.model === 'icon-d2' ? 3400 : 2800;
          return ready({ at: at => base + (at - x) * 0.01, from: FROM });
        }
        if (id === 'rise') return ready({ at: at => 1200 + (at - x) * 0.01, from: FROM });
        if (id === 'climb') return ready({ at: at => 2.5 + (at - x) * 0.0001, from: FROM });
        return feed.field(id, ms, box, choice, step);
      },
      wind: height =>
        ready({
          at: at => [kmh(('metres' in height && height.metres === 3000 ? 60 : 12) + (at - x) * 0.001), 0],
          from: FROM
        }),
      xc: options =>
        ready({ at: at => (options.polar === 'hang-glider' ? 95_000 : 30_000) + (at - x) * 0.1, from: FROM })
    });
    use(source);
    await open();
    Object.assign(S.map, { layer: 'top', peaks: true, launches: false });
    await settle();
    expect(peakTexts().length).toBeGreaterThan(0);
    expect(peakTexts().every(text => text.includes('2800'))).toBe(true);
    try {
      /* switching layer during scrub must not format stale metres as m/s */
      S.scrub = true;
      S.t++;
      await settle();
      expect(peakTexts()).toEqual([]);
      S.map.layer = 'climb';
      await settle();
      expect(peakTexts().length).toBeGreaterThan(0);
      expect(peakTexts().every(text => !text.includes('2800') && text.includes('2.5'))).toBe(true);
      /* switching model during scrub invalidates stale peaks */
      S.map.layer = 'top';
      await settle();
      expect(peakTexts().length).toBeGreaterThan(0);
      expect(peakTexts().every(text => text.includes('2800'))).toBe(true);
      S.model = 'icon-d2';
      await settle();
      expect(peakTexts().length).toBeGreaterThan(0);
      expect(peakTexts().every(text => !text.includes('2800') && text.includes('3400'))).toBe(true);
      S.model = null;
      await settle();
      expect(peakTexts().every(text => text.includes('2800'))).toBe(true);
      /* toggling AGL/MSL during scrub invalidates top/rise peaks */
      S.above = true;
      await settle();
      expect(peakTexts().length).toBeGreaterThan(0);
      expect(peakTexts().every(text => !text.includes('2800') && text.includes('1200'))).toBe(true);
      /* switching wind height during pan invalidates wind peaks */
      S.scrub = false;
      mapStage()!.busy = true;
      S.map.layer = 'speed';
      S.map.height = { kind: 'surface' };
      await settle();
      expect(peakTexts().length).toBeGreaterThan(0);
      expect(peakTexts().every(text => text.includes('12'))).toBe(true);
      S.map.height = { kind: 'sea', metres: 3000 };
      await settle();
      expect(peakTexts().length).toBeGreaterThan(0);
      expect(peakTexts().every(text => text.includes('60'))).toBe(true);
      /* switching XC options during scrub invalidates XC peaks */
      mapStage()!.busy = false;
      S.scrub = true;
      S.map.layer = 'xc';
      await settle();
      expect(peakTexts().length).toBeGreaterThan(0);
      expect(peakTexts().every(text => text.includes('30'))).toBe(true);
      S.xc = { ...S.xc, polar: 'hang-glider' };
      await settle();
      expect(peakTexts().length).toBeGreaterThan(0);
      expect(peakTexts().every(text => text.includes('95'))).toBe(true);
    } finally {
      S.scrub = false;
      S.model = null;
      mapStage()!.busy = false;
    }
  });
});
