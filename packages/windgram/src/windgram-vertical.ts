// The chart's linear height scale and its screen-coordinate transforms.

export interface WindgramScale {
  /** Ignored; the route profile still writes it. */
  anchors?: unknown;
  top: number;
  bottom: number;
  floorM: number;
  topM: number;
}

export function heightToY(view: WindgramScale, heightM: number): number {
  if (heightM <= view.floorM) return view.bottom;
  if (heightM >= view.topM) return view.top;
  return view.bottom - (heightM - view.floorM) / (view.topM - view.floorM) * (view.bottom - view.top);
}

export function yToHeight(view: WindgramScale, y: number): number {
  if (y >= view.bottom) return view.floorM;
  if (y <= view.top) return view.topM;
  return view.floorM + (view.bottom - y) / (view.bottom - view.top) * (view.topM - view.floorM);
}
