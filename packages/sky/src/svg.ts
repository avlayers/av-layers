import type { Command, Slide } from '@av/state';
import type { Box, asSlider } from './elements.ts';

/** SVG as text: elements.ts has what every drawing needs, fills.ts what larger ones need too. */
export {
  asSlider,
  circle,
  drawing,
  drawingParts,
  drawingText,
  emsOf,
  escapeText,
  group,
  hatching,
  path,
  placed,
  plainText,
  rect,
  widthOf,
  words,
  type Box,
  type Data,
  type DrawingParts
} from './elements.ts';
export { blur, clipShape, dots, gradient, type Stop } from './fills.ts';

/** An interactive shape in the same coordinates as the drawing. The view renders it above the paint. */
export type Hit =
  | { readonly ring: { readonly cx: number; readonly cy: number; readonly r: number } }
  | (({ readonly box: Box } | { readonly d: string }) &
      (
        | { readonly key?: string; readonly act: Command; readonly label: string }
        | { readonly slide: Slide; readonly value: ReturnType<typeof asSlider>; readonly drop?: number }
      ));
export type Hits = Hit[];
