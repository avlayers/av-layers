/**
 * The drawn signs. Every sky in the app is made of these, so a cloud on the map, in the guide and in the week is the same cloud.
 * Each function returns SVG. Colours are custom properties with a default, so a host can restyle them without touching this folder.
 */
export { cloud, flock, layer, lens, wisps } from './cloud.ts';
export { BOLT, bolt, stormCeiling, tower } from './tower.ts';
export { fall, flake } from './fall.ts';
export { fog, smoke } from './ground.ts';
export { arrow, barb, barbPath } from './wind.ts';
export { hatch, rooms, sinking, waves, ZONES } from './air.ts';
export { heightOn, ladder, LINE, smooth, through, type Pt } from './line.ts';
