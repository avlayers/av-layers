/** The less common pages and their shell commands load together. */
import './wipe.ts';
import { Install } from '../pages/more/Install.tsx';
import { Keys } from '../pages/more/Keys.tsx';
import { Privacy } from '../pages/more/Privacy.tsx';
import { Sources } from '../pages/more/Sources.tsx';

export const PAGES = {
  keys: Keys,
  sources: Sources,
  privacy: Privacy,
  install: Install
} as const;
export type MorePage = keyof typeof PAGES;
