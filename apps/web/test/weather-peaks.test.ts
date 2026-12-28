/** Weather signs stay aligned when panes resize, and peaks recompute when the shown metric changes mid-gesture. */
import { describe, expect, it } from 'vitest';
import { ready, type Field } from '@av/feed';
import { Stage } from '@av/map';
import { kmh, xy } from '@av/pilot';
import { drawn } from '@av/tokens';
import { S } from '../src/core/state.ts';
import { mapStage } from '../src/map/MapView.tsx';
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
