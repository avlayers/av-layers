import { describe, expect, it } from 'vitest';
import {
  assertNoHorizontalOverflow,
  assertRectWithinViewport,
  assertRightRailClear,
  assertRouteStripLayout,
  COMPACT_VIEWPORTS,
  rectsIntersect,
  type CompactViewportSnapshot,
  type ViewportRect
} from './compact-viewport-smoke.js';

function rect(left: number, top: number, width: number, height: number): ViewportRect {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

function validSnapshot(width: number, height: number): CompactViewportSnapshot {
  return {
    innerWidth: width,
    innerHeight: height,
    documentScrollWidth: width,
    bodyScrollWidth: width,
    rightRail: rect(width - 60, 12, 48, 210),
    rightRailControls: [
      { id: 'site-search', rect: rect(width - 60, 12, 48, 34) },
      { id: 'route-button', rect: rect(width - 60, 132, 48, 34) },
      { id: 'wind-height', rect: rect(width - 60, 176, 48, 46) }
    ],
    timeline: rect(12, height - 110, width - 24, 74),
    dock: rect(8, height - 128, width - 16, 120),
    pointSummary: rect(8, height - 220, width - 16, 80),
    siteSearchPanel: rect(12, 12, width - 78, 120),
    routeStrip: rect(8, height - 270, width - 16, 264),
    routeSummary: rect(16, height - 50, 128, 44),
    routeTools: rect(width - 172, height - 50, 156, 44),
    routeProfile: rect(16, height - 240, width - 32, 180)
  };
}

describe('compact-viewport-smoke layout assertions', () => {
  it('covers 390x844 and 320x640 compact viewports', () => {
    expect(COMPACT_VIEWPORTS).toEqual([
      { width: 390, height: 844 },
      { width: 320, height: 640 }
    ]);
  });

  it('detects horizontal root and body overflow', () => {
    for (const { width, height } of COMPACT_VIEWPORTS) {
      const ok = validSnapshot(width, height);
      expect(() => assertNoHorizontalOverflow(ok, `${width}x${height}`)).not.toThrow();
      expect(() => assertNoHorizontalOverflow({ ...ok, documentScrollWidth: width + 1 }, `${width}x${height}`)).toThrow(/horizontal overflow/);
      expect(() => assertNoHorizontalOverflow({ ...ok, bodyScrollWidth: width + 2 }, `${width}x${height}`)).toThrow(/body horizontal overflow/);
    }
  });

  it('keeps #right-rail and its controls inside the viewport and clear of the bottom timeline', () => {
    for (const { width, height } of COMPACT_VIEWPORTS) {
      const ok = validSnapshot(width, height);
      expect(() => assertRightRailClear(ok, `${width}x${height}`)).not.toThrow();

      // Control overflowing the right viewport edge fails.
      const overflowRight = {
        ...ok,
        rightRail: rect(width - 40, 12, 48, 210),
        rightRailControls: [{ id: 'wind-height', rect: rect(width - 40, 176, 48, 46) }]
      };
      expect(() => assertRightRailClear(overflowRight, `${width}x${height}`)).toThrow(/overflows horizontal viewport/);

      // Control overlapping the bottom timeline fails.
      const overlapsTimeline = {
        ...ok,
        rightRailControls: [{ id: 'wind-height', rect: rect(width - 60, height - 130, 48, 46) }]
      };
      expect(() => assertRightRailClear(overlapsTimeline, `${width}x${height}`)).toThrow(/overlaps bottom timeline/);
    }
  });

  it('validates .route-summary, .route-tools, and peek <-> expanded RouteProfileChart transitions', () => {
    for (const { width, height } of COMPACT_VIEWPORTS) {
      const expanded = validSnapshot(width, height);
      expect(() => assertRouteStripLayout(expanded, 'expanded', `${width}x${height}`)).not.toThrow();

      const peek = { ...expanded, routeStrip: rect(8, height - 80, width - 16, 74), routeProfile: null };
      expect(() => assertRouteStripLayout(peek, 'peek', `${width}x${height}`)).not.toThrow();

      // .route-summary overflowing #route-strip or viewport fails.
      const summaryOverflow = { ...expanded, routeSummary: rect(16, height - 50, width, 44) };
      expect(() => assertRouteStripLayout(summaryOverflow, 'expanded', `${width}x${height}`)).toThrow(/overflows/);

      // .route-summary overlapping .route-tools fails.
      const summaryOverlap = { ...expanded, routeSummary: rect(16, height - 50, width - 160, 44) };
      expect(() => assertRouteStripLayout(summaryOverlap, 'expanded', `${width}x${height}`)).toThrow(/overlaps \.route-tools/);

      // #route-strip overlapping #right-rail fails.
      const stripHitsRail = { ...expanded, routeStrip: rect(8, 180, width - 16, height - 186) };
      expect(() => assertRouteStripLayout(stripHitsRail, 'expanded', `${width}x${height}`)).toThrow(/overlaps #right-rail/);

      // Profile left visible in peek state fails.
      expect(() => assertRouteStripLayout(expanded, 'peek', `${width}x${height}`)).toThrow(/hidden in peek/);

      // Profile missing or clipped under 100px in expanded state fails.
      expect(() => assertRouteStripLayout(peek, 'expanded', `${width}x${height}`)).toThrow(/missing in expanded/);
      expect(() => assertRouteStripLayout({ ...expanded, routeProfile: rect(16, height - 140, width - 32, 60) }, 'expanded', `${width}x${height}`)).toThrow(/< 100px/);
    }
  });

  it('treats sub-pixel touching edges as non-intersecting and real overlaps as intersecting', () => {
    expect(rectsIntersect(rect(0, 0, 100, 40), rect(100, 0, 100, 40))).toBe(false);
    expect(rectsIntersect(rect(0, 0, 100, 40), rect(99.6, 0, 100, 40))).toBe(false);
    expect(rectsIntersect(rect(0, 0, 100, 40), rect(98, 0, 100, 40))).toBe(true);
    expect(() => assertRectWithinViewport(rect(-1, 0, 50, 50), { innerWidth: 320, innerHeight: 640 }, 'box')).toThrow(/overflows horizontal viewport/);
  });
});
