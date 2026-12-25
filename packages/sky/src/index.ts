/**
 * The air over a place, drawn. Data flows one way: `Hour` → `read` (what the air does) → `readDay` (what it does through the day) →
 * `paint…` (SVG text). No fetch, no DOM.
 */
export type { Hour, Level, Place, Risks, Storm, Zone } from './hour.ts';
export { airAt, jump, read, strongestWind, windAt, type Air, type Deck } from './read/index.ts';
export { readDay, type Day, type Kind } from './day/index.ts';
export { paintDay, paintWind, type Frame } from './paint/day/index.ts';
export { nowGeo, paintNow, rose, sock, type NowFrame, type NowGeo } from './paint/now/index.ts';
export { paintField } from './paint/field.ts';
export { paintColumn } from './paint/column.ts';
export { streamer, type Fresh, type Measured } from './paint/live.ts';
export { lidAt, probe } from './probe.ts';
export { isStormy, rises, RULES } from './rules.ts';
export type { Limits } from './strain.ts';
export { topicOf, WORDS, type Topic } from './words.ts';
export { liftInk, liftTone } from './tones.ts';
export * as shapes from './shapes/index.ts';
export * as air from './air.ts';
