import { describe, expect, it, vi } from 'vitest';
import { computePointRevealTarget, easePointIntoClearView } from './point-camera';

describe('point-camera', () => {
  it('centers the tapped point into the unobscured upper map space above #point-card on mobile', () => {
    const target = computePointRevealTarget({
      pointPx: { x: 210, y: 610 },
      viewport: { width: 390, height: 844 },
      cardRect: { left: 8, top: 386, right: 382, bottom: 774 },
      topbarBottomPx: 84,
    });
    expect(target).not.toBeNull();
    expect(target![0]).toBe(195);
    // Usable vertical space is between topbar (94px) and sheet top (374px) -> ~234px, well above the sheet!
    expect(target![1]).toBeGreaterThan(190);
    expect(target![1]).toBeLessThan(265);
  });

  it('anticipates the full Windgram sheet on mobile even while #point-card is still in its 28px loading state', () => {
    const target = computePointRevealTarget({
      pointPx: { x: 195, y: 422 },
      viewport: { width: 390, height: 844 },
      // Tiny 28px loading strip near the bottom before SVG renders:
      cardRect: { left: 8, top: 748, right: 382, bottom: 776 },
      topbarBottomPx: 84,
    });
    expect(target).not.toBeNull();
    // Must target the upper usable space (< 260px), never full-screen center (~420px) behind the sheet.
    expect(target![1]).toBeLessThan(260);
  });

  it('lifts the estimated mobile sheet above a taller measured dock', () => {
    const at = (bottomClearancePx: number) => computePointRevealTarget({
      pointPx: { x: 195, y: 700 },
      viewport: { width: 390, height: 844 },
      cardRect: { left: 8, top: 748, right: 382, bottom: 776 },
      topbarBottomPx: 84,
      bottomClearancePx,
    })![1];
    expect(at(160)).toBeLessThan(at(68));
  });

  it('keeps the desktop camera stationary when the point is already in the upper band above #point-card', () => {
    const offset = computePointRevealTarget({
      pointPx: { x: 640, y: 220 },
      viewport: { width: 1280, height: 800 },
      cardRect: { left: 230, top: 380, right: 1050, bottom: 700 },
    });
    expect(offset).toBeNull();
  });

  it('frames the point in the unobscured upper map band above the bottom-docked #point-card on desktop', () => {
    const target = computePointRevealTarget({
      pointPx: { x: 640, y: 540 },
      viewport: { width: 1280, height: 800 },
      cardRect: { left: 230, top: 380, right: 1050, bottom: 700 },
    });
    expect(target).not.toBeNull();
    expect(target![0]).toBe(640);
    // Usable upper band is between topbar (96px) and card top (360px) -> ~228px.
    expect(target![1]).toBeGreaterThan(150);
    expect(target![1]).toBeLessThan(340);
  });

  it('anticipates the bottom-docked desktop #point-card height during the initial loading state', () => {
    const target = computePointRevealTarget({
      pointPx: { x: 640, y: 560 },
      viewport: { width: 1280, height: 800 },
      cardRect: { left: 230, top: 672, right: 1050, bottom: 700 },
    });
    expect(target).not.toBeNull();
    expect(target![1]).toBeLessThan(320);
  });

  it('returns into the map beside a landscape card and leaves the anchored desktop card room', () => {
    const pointPx = { x: -200, y: 200 };
    expect(computePointRevealTarget({
      pointPx, viewport: { width: 568, height: 320 }, cardRect: { left: 118, top: 76, right: 450, bottom: 228 },
      topbarBottomPx: 56, bottomClearancePx: 86
    })).toEqual([84, 153]);
    const target = computePointRevealTarget({
      pointPx, viewport: { width: 768, height: 1024 }, cardRect: null,
      anchoredCard: true, recenter: true, edges: { left: 68, right: 64 }
    });
    expect(target![0] + 18 + 350).toBeLessThanOrEqual(768 - 64);
  });

  it('prefers map.easeTo with exact centerOffset + pointCamera eventData and respects reduced motion', () => {
    const easeTo = vi.fn();
    const map = {
      project: () => ({ x: 195, y: 500 }),
      getCenter: () => ({ lng: -79 }),
      easeTo,
      getContainer: () => ({
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844 }),
      }),
    };
    const card = {
      hidden: false,
      getBoundingClientRect: () => ({ left: 8, top: 386, right: 382, bottom: 774, width: 374, height: 388 }),
    };
    const topbar = {
      getBoundingClientRect: () => ({ left: 12, top: 12, right: 330, bottom: 84, width: 318, height: 72 }),
    };
    const root = {
      ownerDocument: { defaultView: { matchMedia: () => ({ matches: true }) } },
      querySelector: (selector: string) => (selector === '#point-card' ? card : selector === '#topbar' ? topbar : null),
    } as unknown as ParentNode;

    expect(easePointIntoClearView(map, root, { lat: 37.65, lon: -79.8 })).toBe(true);
    expect(easeTo).toHaveBeenCalledOnce();
    const [opts, eventData] = easeTo.mock.calls[0]!;
    expect(opts.center).toEqual([-79.8, 37.65]);
    expect(opts.offset[0]).toBe(0);
    expect(opts.offset[1]).toBeLessThan(-150);
    expect(opts.duration).toBe(0);
    expect(eventData).toEqual({ pointCamera: true });
  });

  it('projects and centres a point across ±180° on the world copy under the camera', () => {
    const easeTo = vi.fn(), project = vi.fn(() => ({ x: 1190, y: 790 }));
    const map = { project, getCenter: () => ({ lng: 179 }), easeTo, getContainer: () => ({ clientWidth: 1200, clientHeight: 800 }) };
    const root = { querySelector: () => null } as unknown as ParentNode;
    easePointIntoClearView(map, root, { lat: 40, lon: -172 });
    expect(project).toHaveBeenCalledWith([188, 40]);
    expect(easeTo.mock.calls[0]![0].center).toEqual([188, 40]);
  });

  /** A page of boxes by selector, and the y the camera would put the point at. */
  function frame(size: { width: number; height: number }, pointY: number, boxes: Record<string, [top: number, bottom: number, left?: number, right?: number]>) {
    const easeTo = vi.fn();
    const map = { project: () => ({ x: size.width / 2, y: pointY }), getCenter: () => ({ lng: 8 }), easeTo, getContainer: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, right: size.width, bottom: size.height, ...size }) }) };
    const root = {
      ownerDocument: { defaultView: { matchMedia: () => ({ matches: true }) } },
      querySelector: (selector: string) => {
        const box = boxes[selector];
        return box ? { hidden: false, getBoundingClientRect: () => ({ left: box[2] ?? 0, right: box[3] ?? size.width, top: box[0], bottom: box[1], width: (box[3] ?? size.width) - (box[2] ?? 0), height: box[1] - box[0] }) } : null;
      }
    } as unknown as ParentNode;
    const moved = easePointIntoClearView(map, root, { lat: 46, lon: 8 });
    return moved ? size.height / 2 + easeTo.mock.calls[0]![0].offset[1] : null;
  }

  it('frames a phone\'s point above the whole bottom stack, which holds the Field dock over the card', () => {
        const boxes = { '#point-summary': [620, 724], '#clock-foot': [718, 844] } satisfies Record<string, [number, number]>;
    const y = frame({ width: 390, height: 844 }, 590, { ...boxes, '#map-dock': [556, 844] }), cardOnly = frame({ width: 390, height: 844 }, 590, boxes);
    // In the map left clear above the stack, near its middle; measured from the card alone the point lands a hand higher.
    expect(y).toBeGreaterThan(250);
    expect(y!).toBeLessThan(556);
    expect(y!).toBeGreaterThan(cardOnly!);
  });

  it('keeps a wide screen\'s point above the Field dock on the Clock', () => {
    const y = frame({ width: 1280, height: 720 }, 600, { '#point-summary': [300, 408, 700, 1050], '#field-dock': [570, 622], '#clock-foot': [630, 720] });
    expect(y).not.toBeNull();
    expect(y!).toBeLessThan(570);
  });
});
