/** Rarely used pages, in one bundle. */
import { Install } from './Install.tsx';
import { Keys } from './Keys.tsx';
import { Privacy } from './Privacy.tsx';
import { Report } from './Report.tsx';
import { Assistants } from './Assistants.tsx';
import { Sources } from './Sources.tsx';

export const PAGES = {
  keys: Keys,
  sources: Sources,
  report: Report,
  privacy: Privacy,
  assistants: Assistants,
  install: Install
} as const;
export type MorePage = keyof typeof PAGES;
