/** The texture of the clouds. The host draws one cloud into each box, with its base `foot` px above the lower edge, for the soft edge below it. */
export const CLOUD_SHEET = { w: 1024, h: 512, foot: 20 } as const;
/** A small cloud of one of four shapes, or a thundercloud. */
export type CloudKind = 0 | 1 | 2 | 3 | 'tower';
interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
const small = (i: number): Box => ({ x: i * 200, y: 0, w: 200, h: 256 });
/** Place of each kind in the texture, px. */
export const CLOUD_BOXES: Readonly<Record<CloudKind, Box>> = {
  0: small(0),
  1: small(1),
  2: small(2),
  3: small(3),
  tower: { x: 0, y: 256, w: 240, h: 256 }
};
