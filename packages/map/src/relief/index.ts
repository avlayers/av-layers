/** The 3D view. A separate entry, so its code loads on first use. */
export { nearestTower, type PictureSize } from './camera.ts';
export { CLOUD_BOXES, CLOUD_SHEET, type CloudKind } from './clouds.ts';
export { area, arrow, line, quad, type Color, type Corners } from './flat.ts';
export type { Vec3 } from './gl.ts';
export type { FrameContext, Conditions, Layer, Puff, ReliefScene, Subject, Tint } from './scene.ts';
export { MAX_LAYERS } from './shaders.ts';
export { ReliefView, type Sight } from './view.ts';
export { FINE, groundAround, WIDE, World } from './world.ts';
