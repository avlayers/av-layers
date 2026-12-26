/** The 3D view. A separate entry, so its code loads on first use. */
export { CLOUD_BOXES, CLOUD_SHEET, type CloudKind } from './clouds.ts';
export { arrow, line, quad, type Color, type Corners } from './flat.ts';
export type { Vec3 } from './gl.ts';
export type { FrameContext, Conditions, Puff, ReliefScene, Subject } from './scene.ts';
export { ReliefView } from './view.ts';
export { FINE, World } from './world.ts';
