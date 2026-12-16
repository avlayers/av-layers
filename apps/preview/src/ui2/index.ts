import { createPreviewApp } from '../app/create-preview-app';
import { createTapeTimeline } from './clock';
import { hoverHtml } from './hover';

export { App2 } from './app2';
/**
 * The app wired with the Clock as its timeline. The redesign imports the current shell's wiring and views statically,
 * here and in `App2`, so its chunk rides on theirs and the build splits none of the chunks a first forecast loads today.
 */
export const createPreviewApp2: typeof createPreviewApp = options => createPreviewApp({ ...options, timeline: createTapeTimeline, hover: hoverHtml });
