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
  // Peek stands in the left margin, over the dock: the card keeps to its right.
  const tools = root.querySelector?.<HTMLElement>('#peek-toggle')?.getBoundingClientRect();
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

/** Tracks the selected point, its return direction and the desktop card's screen position. */
export function createPointAnchor(map: AnchorMap, card: () => HTMLElement | null, root: ParentNode) {
  let point: GeoPoint | null = null, side: CardSide | null = null, dockObserver: ResizeObserver | null = null;
  const sync = (): void => {
    const node = card();
    if (!node) return;
    const phone = isPhoneLayout(node.ownerDocument?.defaultView);
    if (!point || phone) {
      if (node.style.getPropertyValue('--card-at')) {
        node.style.removeProperty('--card-at'); node.removeAttribute('data-side'); node.removeAttribute('data-room-above');
      }
      if (!point) { node.removeAttribute('data-offscreen'); return; }
    }
    const container = map.getContainer(), width = container.clientWidth, height = container.clientHeight, box = container.getBoundingClientRect();
    const projected = map.project([lonNear(point.lon, map.getCenter().lng), point.lat]);
    const { x, y } = projected;
    const topbar = root.querySelector<HTMLElement>('#topbar'), dock = root.querySelector<HTMLElement>('#map-dock');
    const top = (topbar ? topbar.getBoundingClientRect().bottom - box.top : 0) + 8;
    const bottom = (dock ? dock.getBoundingClientRect().top - box.top : height) - 8;
    const outside = x < 0 || x > width || y < 0 || y > height;
    const hit = outside ? null : node.ownerDocument.elementFromPoint?.(box.left + x, box.top + y);
    const edges = phone || outside ? null : cardEdges(root, box);
    const fit = edges && cardRoom(x, width, edges);
    const cardHeight = edges ? node.offsetHeight || 132 : 0;
    const above = y - GAP - cardHeight;
    const cramped = edges && !fit && above < top && y + GAP + cardHeight > bottom;
    const away = outside || !!cramped || !!hit?.closest('#topbar, #route-button, #right-rail, .sh-dock, .sh-clock, .sh-wind, .sh-float, #point-wind-ribbon') ||
      (phone && !!hit?.closest('.sh-place'));
    node.toggleAttribute('data-offscreen', away);
    if (away) node.style.setProperty('--pin-angle', `${Math.round(Math.atan2(y - (top + bottom) / 2, x - width / 2) * 180 / Math.PI)}deg`);
    if (!edges || away) return;
    if (!side || (fit && fit !== side && (side === 'right' ? projected.x > lastRightFit(width, edges) : projected.x < edges.left + GAP + CARD_WIDTH))) side = fit ?? 'right';
    const place = cardPlacement(projected, side, { width, height, top, bottom }, cardHeight);
    if (!place) return;
    if (fit) node.dataset.side = side;
    else {
      // Between the two side fits on a tablet, let the pin pass above or below the card.
      node.removeAttribute('data-side');
      place.left = Math.max(edges.left, Math.min(x - CARD_WIDTH / 2, width - edges.right - CARD_WIDTH));
      place.top = above >= top ? above : y + GAP;
    }
    node.toggleAttribute('data-room-above', place.top > height - place.top - cardHeight);
    node.style.setProperty('--card-at', `translate(${Math.round(place.left)}px, ${Math.round(place.top)}px)`);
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
