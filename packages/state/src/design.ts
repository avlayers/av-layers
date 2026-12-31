/** Names for what the design draws. It has a style for each theme and a picture for each sign. */
import type { Reason, REASONS } from '@av/pilot';

/** Map styles, as in links and in the storage. */
export const THEMES = ['stone', 'slate', 'chart', 'classic', 'sat'] as const;
export type Theme = (typeof THEMES)[number];

/** Of a reason, of missing data, and of a message. */
export type SignName =
  | (typeof REASONS)[Reason]['icon']
  | 'camera'
  | 'copy'
  | 'cube'
  | 'file'
  | 'history'
  | 'off'
  | 'refresh'
  | 'route'
  | 'save'
  | 'star'
  | 'trash';
