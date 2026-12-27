import type { DismissStack } from './dismiss-stack';
import type { PreviewContext } from './context';
import type { PreviewOps } from './display-ops';
import { syncSnowglobeBrowserUrl } from './snowglobe-state';

type History = PreviewContext['history'];

/**
 * An open layer holds one history entry, so system Back closes it before it leaves the view. Only a page the pilot has
 * touched adds the entry (`active`), so a shared link's first Back still leaves; sticky activation, because a sheet's code
 * can take longer than transient activation lasts to arrive at one bar.
 */
export const layerDepth = (history: History, active = () => navigator.userActivation?.hasBeenActive ?? true) => (depth: number) => {
  if (depth === 0) history.releaseLayer();
  else if (active()) history.holdLayer();
};

/** The popstate: a layer's pop closes the top layer and keeps what was changed in it on the entry now current. */
export const layerPop = (history: History, popovers: Pick<DismissStack, 'closeTop' | 'depth'>, ops: Pick<PreviewOps, 'writeUrl' | 'applyHistory'>) => () => history.popped(kind => {
  if (kind === 'view') { void ops.applyHistory(); return; }
  if (kind === 'stale') return;
  if (kind === 'layer') popovers.closeTop(document.activeElement);
  ops.writeUrl('replace');
  syncSnowglobeBrowserUrl();
  // Any layer still open holds again, after the entry below took the URL.
  if (kind === 'layer' && popovers.depth > 0) history.holdLayer();
});
