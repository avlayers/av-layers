/**
 * The air over a place, drawn. Data flows one way: `Hour` → `read` (what the air does) → `readDay` (what it does through the day) →
 * `paint…` (SVG text). No fetch, no DOM.
 */
export type { Hour, Level, Place, Risks, Storm, Zone } from './hour.ts';
export { airAt, jump, read, windAt, type Air, type Deck } from './read.ts';
export { readDay, type Day, type Kind } from './day.ts';
export { paintDay, paintWind, type Frame, type Limits } from './paint-day.ts';
export { nowGeo, paintNow, rose, sock, type Mark, type NowFrame, type NowGeo } from './paint-now.ts';
export { paintField } from './paint-field.ts';
export { paintColumn } from './paint-column.ts';
export { streamer, type Fresh, type Measured } from './paint-live.ts';
export { probe } from './probe.ts';
export { RULES } from './rules.ts';
export { topicOf, WORDS, type Topic } from './words.ts';
export { liftInk, liftTone } from './tones.ts';
export * as shapes from './shapes.ts';
export * as air from './air.ts';
