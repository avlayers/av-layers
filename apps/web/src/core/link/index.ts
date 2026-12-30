/** Links to the current view. v1 and v2 read the same links; parameters that only v2 has are ignored by v1. */
export { isLayer } from './names.ts';
export { readLink, type Linked } from './read.ts';
export { writeLink, type Sending } from './write.ts';
export { scaleOfZoom, viewParts } from './zoom.ts';
