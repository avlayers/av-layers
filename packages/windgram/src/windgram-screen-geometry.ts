// Inverse screen transform and bounds of one mounted chart SVG.

export interface ScreenGeometry {
  readonly inverse: DOMMatrix;
  readonly bounds: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };
  readonly vw: number;
  readonly vh: number;
}

export function readScreenGeometry(host: HTMLElement, svg: SVGSVGElement | null, ownerDocument: Document): ScreenGeometry | null {
  const matrix = svg?.getScreenCTM() ?? null;
  if (!matrix) return null;
  const { left, top, right, bottom } = host.getBoundingClientRect();
  const axis = svg?.nextElementSibling;
  const plotLeft = axis?.classList.contains('wg-axis-pin') ? axis.getBoundingClientRect().right : left;
  const viewport = ownerDocument.defaultView;
  return {
    inverse: matrix.inverse(),
    bounds: { left: plotLeft, top, right, bottom },
    vw: viewport?.innerWidth ?? Infinity,
    vh: viewport?.innerHeight ?? Infinity,
  };
}
