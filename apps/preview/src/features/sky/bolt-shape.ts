/** The storm bolt in a unit square, drawn by the map's storm images and the key's Storm chips; the Windgram's copy, `@av/windgram/glyphs`, must match (`storm-bolts.test.ts`). */
export const BOLT_POINTS = [[0.58, 0.02], [0.18, 0.56], [0.46, 0.56], [0.34, 0.98], [0.82, 0.4], [0.54, 0.4], [0.7, 0.02]] as const;
export const BOLT_FILL = '#FFD400', BOLT_RIM = '#262034';
/** Level 3 (model lightning): a `BOLT_FILL` diamond, tip to tip, with a `BOLT_RIM` rim and a `BOLT_RIM` bolt inside. */
export const LIGHTNING_DIAMOND_PX = 24, LIGHTNING_RIM_PX = 1.5, LIGHTNING_BOLT_PX = 13;
export const BOLT_SVG = BOLT_POINTS.join(' ');
const RIM = LIGHTNING_RIM_PX * Math.SQRT2 / LIGHTNING_DIAMOND_PX, BOLT_SPAN = LIGHTNING_BOLT_PX / LIGHTNING_DIAMOND_PX;
export const DIAMOND_FACE = `0.5,${RIM} ${1 - RIM},0.5 0.5,${1 - RIM} ${RIM},0.5`;
export const DIAMOND_BOLT = `translate(${(1 - BOLT_SPAN) / 2} ${(1 - BOLT_SPAN) / 2}) scale(${BOLT_SPAN})`;
