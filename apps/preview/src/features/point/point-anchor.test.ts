import { expect, it } from 'vitest';
import { Window } from 'happy-dom';
import { cardPlacement, cardRoom, createPointAnchor, lastRightFit } from './point-anchor';

it('opens the card on the right, on the left when only the left has room, and reports no room on a narrow map', () => {
  expect(cardRoom(300, 1440)).toBe('right');
  expect(cardRoom(1100, 1440)).toBe('left');
  expect(cardRoom(320, 640)).toBeNull();
  expect(cardRoom(lastRightFit(1440), 1440)).toBe('right');
  expect(cardRoom(lastRightFit(1440) + 1, 1440)).toBe('left');
});

it('centres the card on the point between the bars, pins its tail to the point, and hides it off screen', () => {
  const view = { width: 1440, height: 900, top: 60, bottom: 760 };
  expect(cardPlacement({ x: 700, y: 400 }, 'right', view, 128)).toEqual({ left: 718, top: 336, tail: 64 });
  expect(cardPlacement({ x: 700, y: 400 }, 'left', view, 128)).toMatchObject({ left: 332 });
  // Near the top bar the card stops at it and the tail moves up to the point.
  expect(cardPlacement({ x: 700, y: 70 }, 'right', view, 128)).toEqual({ left: 718, top: 60, tail: 18 });
  expect(cardPlacement({ x: 700, y: 740 }, 'right', view, 128)).toEqual({ left: 718, top: 632, tail: 108 });
  expect(cardPlacement({ x: -5, y: 400 }, 'right', view, 128)).toBeNull();
});

it('clamps desktop card left clear of #right-rail when zoomed viewport leaves no single-side fit', () => {
  const win = new Window({ width: 765, height: 480 });
  const doc = win.document as unknown as Document;
  try {
    const root = doc.createElement('div');
    const rail = doc.createElement('aside');
    rail.id = 'right-rail';
    rail.getBoundingClientRect = () => ({ left: 705, right: 753, top: 12, bottom: 330, width: 48, height: 318 } as DOMRect);
    const card = doc.createElement('section');
    Object.defineProperty(card, 'offsetWidth', { value: 350 });
    Object.defineProperty(card, 'offsetHeight', { value: 152 });
    root.append(rail, card);
    doc.body.appendChild(root);
    const container = doc.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 765 });
    Object.defineProperty(container, 'clientHeight', { value: 480 });
    container.getBoundingClientRect = () => ({ left: 0, right: 765, top: 0, bottom: 480, width: 765, height: 480 } as DOMRect);
    const projected = { x: 375, y: 200 };
    const map = {
      project: () => projected,
      getCenter: () => ({ lng: 0 }),
      getContainer: () => container
    };
    const anchor = createPointAnchor(map, () => card, root);
    anchor.show({ lat: 46, lon: 7 });
    const match = card.style.getPropertyValue('--card-at').match(/translate\((\d+)px,/);
    expect(match).not.toBeNull();
    const left = Number(match![1]);
    // Card right edge (left + 350) must stay clear of #right-rail (705 - 4 = 701).
    expect(left + 350).toBeLessThanOrEqual(701);
    expect(card.style.getPropertyValue('--card-at')).toBe('translate(200px, 30px)');
    expect(card.hasAttribute('data-side')).toBe(false);
    expect(card.hasAttribute('data-room-above')).toBe(false);
    projected.y = 460;
    anchor.sync();
    expect(card.hasAttribute('data-room-above')).toBe(true);
    anchor.clear();
    expect(card.hasAttribute('data-room-above')).toBe(false);
  } finally {
    void win.happyDOM.close();
  }
});

it.each([390, 1200])('points back to the selection across edges and under controls at %d px', width => {
  const win = new Window({ width, height: 844 });
  const doc = win.document as unknown as Document;
  try {
    const card = doc.createElement('section'), container = doc.createElement('div'), dock = doc.createElement('div');
    dock.id = 'map-dock';
    dock.getBoundingClientRect = () => ({ top: 480 } as DOMRect);
    doc.body.append(container, card, dock);
    Object.defineProperties(container, { clientWidth: { value: width }, clientHeight: { value: 844 } });
    container.getBoundingClientRect = () => ({ top: 0, left: 0, right: width } as DOMRect);
    const projected = { x: width / 2, y: 240 };
    const anchor = createPointAnchor({
      getContainer: () => container, getCenter: () => ({ lng: 179 }),
      project: ([lon]) => { expect(lon).toBe(181); return projected; }
    }, () => card, doc.body);
    anchor.show({ lat: 0, lon: -179 });
    expect(card.hasAttribute('data-offscreen')).toBe(false);
    for (const [x, y, deg] of [[-16, 240, 180], [width + 5, 240, 0], [width / 2, -10, -90], [width / 2, 860, 90]] as const) {
      Object.assign(projected, { x, y });
      anchor.sync();
      expect(card.hasAttribute('data-offscreen')).toBe(true);
      expect(card.style.getPropertyValue('--pin-angle')).toBe(`${deg}deg`);
    }
    projected.y = 240;
    const rail = doc.createElement('div');
    rail.id = 'right-rail';
    doc.elementFromPoint = () => rail;
    anchor.sync();
    expect(card.hasAttribute('data-offscreen')).toBe(true);
    doc.elementFromPoint = () => container;
    anchor.sync();
    expect(card.hasAttribute('data-offscreen')).toBe(false);
    anchor.clear();
  } finally {
    void win.happyDOM.close();
  }
});
