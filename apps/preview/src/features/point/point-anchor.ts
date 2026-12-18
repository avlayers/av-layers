import type { GeoPoint } from '@av/client';
import { isPhoneLayout } from '../../platform/layout';
import { lonNear } from '../map/mercator';

/** Width of the desktop card. */
const CARD_WIDTH = 350;
/** The gap between the point and the card's tail. */
const GAP = 18;
/** Room the card leaves at each side: the left margin, and the right rail's column (both grow by the safe-area insets). */
export interface Edges { readonly left: number; readonly right: number }
const EDGES: Edges = { left: 12, right: 64 };

interface AnchorMap {
  project(lngLat: [number, number]): { x: number; y: number };
  getCenter(): { lng: number };
  getContainer(): HTMLElement;
}

type CardSide = 'left' | 'right';

/** The side with room for the card at `x`: right first, then left; null when neither has it. */
export function cardRoom(x: number, width: number, edges: Edges = EDGES): CardSide | null {
  if (x + GAP + CARD_WIDTH <= width - edges.right) return 'right';
  return x - GAP - CARD_WIDTH >= edges.left ? 'left' : null;
}

/** The rightmost `x` whose card still fits on the right. */
export const lastRightFit = (width: number, edges: Edges = EDGES): number => width - edges.right - GAP - CARD_WIDTH;

/** The card's side room inside the map `box`: the chrome already sits inside the safe area, so its edges bound the card. */
export function cardEdges(root: ParentNode, box: { left: number; right: number }): Edges {
  const topbar = root.querySelector?.<HTMLElement>('#topbar'), rail = root.querySelector?.<HTMLElement>('#right-rail');
  // The map tools stand in the left margin, from the dock up: the card keeps to their right.
  const tools = root.querySelector?.<HTMLElement>('.sh-tools')?.getBoundingClientRect();
  return {
    left: tools?.width ? tools.right - box.left + 8 : topbar ? topbar.getBoundingClientRect().left - box.left : EDGES.left,
    right: rail ? box.right - rail.getBoundingClientRect().left + 4 : EDGES.right
  };
}

/** Where the card sits beside the point: its box and the tail's height inside it; null while the point is off screen. */
export function cardPlacement(point: { x: number; y: number }, side: CardSide, view: { width: number; height: number; top: number; bottom: number }, cardHeight: number) {
  if (point.x < 0 || point.y < 0 || point.x > view.width || point.y > view.height) return null;
  const left = side === 'right' ? point.x + GAP : point.x - GAP - CARD_WIDTH;
  const top = Math.max(view.top, Math.min(point.y - cardHeight / 2, view.bottom - cardHeight));
  return { left: Math.round(left), top: Math.round(top), tail: Math.round(Math.max(18, Math.min(cardHeight - 18, point.y - top))) };
}

/**
 * Keeps the desktop point card beside its point while the map moves: the side is chosen once when
 * the card opens, and the card hides while the point is off screen. On a phone the card docks above the
 * controls and this does nothing.
 */
export function createPointAnchor(map: AnchorMap, card: () => HTMLElement | null, root: ParentNode) {
  let point: GeoPoint | null = null, side: CardSide | null = null, dockObserver: ResizeObserver | null = null;
  const sync = (): void => {
    const node = card();
    if (!node) return;
    if (!point || isPhoneLayout(node.ownerDocument?.defaultView)) {
      node.style.removeProperty('--card-at'); node.removeAttribute('data-side'); node.removeAttribute('data-offscreen'); node.removeAttribute('data-room-above');
      return;
    }
    const container = map.getContainer(), width = container.clientWidth, height = container.clientHeight, box = container.getBoundingClientRect();
    const projected = map.project([lonNear(point.lon, map.getCenter().lng), point.lat]);
    const topbar = root.querySelector<HTMLElement>('#topbar'), dock = root.querySelector<HTMLElement>('#map-dock');
    const edges = cardEdges(root, box), fit = cardRoom(projected.x, width, edges);
    side ??= fit ?? 'right';
    const top = (topbar ? topbar.getBoundingClientRect().bottom - box.top : 0) + 8;
    const bottom = (dock ? dock.getBoundingClientRect().top - box.top : height) - 8;
    const cardHeight = node.offsetHeight || 132;
    const place = cardPlacement(projected, side, { width, height, top, bottom }, cardHeight);
    node.dataset.side = side;
    if (!place) { node.dataset.offscreen = ''; return; }
    const cardWidth = node.offsetWidth || CARD_WIDTH;
    const left = fit === null ? Math.max(edges.left, Math.min(place.left, width - edges.right - cardWidth)) : place.left;
    node.removeAttribute('data-offscreen');
    node.toggleAttribute('data-room-above', place.top > height - place.top - cardHeight);
    node.style.setProperty('--card-at', `translate(${Math.round(left)}px, ${place.top}px)`);
    node.style.setProperty('--tail-y', `${place.tail}px`);
  };
  const watchDock = (): void => {
    dockObserver?.disconnect();
    dockObserver = null;
    const dock = root.querySelector?.<HTMLElement>('#map-dock');
    const Observer = dock?.ownerDocument?.defaultView?.ResizeObserver;
    if (dock && Observer) {
      dockObserver = new Observer(() => { if (point) sync(); });
      dockObserver.observe(dock);
    }
  };
  return {
    show(next: GeoPoint) { point = next; side = null; watchDock(); sync(); },
    sync,
    clear() { dockObserver?.disconnect(); dockObserver = null; point = null; side = null; sync(); }
  };
}
