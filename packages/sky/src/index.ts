/** Pictures of the air: `paint…` turns what @av/air reads from the hours into SVG text, styled by sky.css. Without network and DOM. */
export { paintClouds, paintDay, paintWind, paintWinds, type Frame } from './paint/day/index.ts';
export { nowGeo, paintNow, rose, type NowFrame, type NowGeo, type PartName } from './paint/now/index.ts';
export { paintField } from './paint/field.ts';
export { paintLift, type LiftColumn } from './paint/lift.ts';
export { paintColumn, type Column } from './paint/column.ts';
export { BASE_ERROR, CHECKED, NAMES, SHEARED, topicOf, WORDS, type Topic } from './words.ts';
export * as shapes from './shapes/index.ts';
