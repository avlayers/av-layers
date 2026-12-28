/** Drawings as pixels, for files and textures. */

/** The layers of the stylesheet that drawings need (styles/index.css). */
const LAYERS: ReadonlySet<string> = new Set(['tokens', 'drawing']);
/** Cross-origin stylesheets throw SecurityError on `cssRules`; skip them so drawings still render. */
const rulesOf = (sheet: CSSStyleSheet): readonly CSSRule[] => {
  try {
    return [...sheet.cssRules];
  } catch {
    return [];
  }
};
/** A drawing outside of the page cannot use its stylesheet, so it gets a copy of those layers. */
const styles = (): string =>
  [...document.styleSheets]
    .flatMap(rulesOf)
    .filter(rule => rule instanceof CSSLayerBlockRule && LAYERS.has(rule.name))
    .map(rule => rule.cssText)
    .join('');
const standalone = (svg: string): string =>
  svg.replace(
    /^<svg([^>]*)>/,
    (_, own: string) => `<svg xmlns="http://www.w3.org/2000/svg"${own}><style><![CDATA[${styles()}]]></style>`
  );
/** Draws an SVG on a canvas, `scale` pixels for each px. Fails if the browser cannot draw it. */
export async function rasterised(svg: string, scale = 1): Promise<HTMLCanvasElement> {
  const image = new Image();
  const url = URL.createObjectURL(new Blob([standalone(svg)], { type: 'image/svg+xml' }));
  try {
    image.src = url;
    await image.decode();
  } finally {
    URL.revokeObjectURL(url);
  }
  const canvas = Object.assign(document.createElement('canvas'), {
    width: image.width * scale,
    height: image.height * scale
  });
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}
