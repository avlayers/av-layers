/** Which part of the app draws which pane or page. A part registers itself; heavy ones load on their first use. */
import type { ComponentType } from 'preact';
import { bring, later, type Later } from '../core/later.ts';
import { act } from '../core/run.ts';
import { S, type FullPage, type Pane } from '../core/state.ts';

export interface PaneView {
  readonly Body: ComponentType<{ readonly w: number }>;
  /** Buttons over the map: in the top corners, and above the pane. Without them the map keeps its own. */
  readonly Top?: ComponentType;
  readonly Low?: ComponentType;
  /** No bar of time under it. */
  readonly timeless?: true;
  /** Cannot be pulled. */
  readonly fixed?: true;
  /** Works on the map while open, so the picker of layers and the key stay away. */
  readonly tool?: true;
}
const panes = new Map<Pane, Later<PaneView>>();
const pages = new Map<FullPage, Later<ComponentType>>();
export const pane = (name: Pane, load: () => Promise<PaneView>): void => {
  panes.set(name, later(load));
};
export const page = (name: FullPage, load: () => Promise<ComponentType>): void => {
  pages.set(name, later(load));
};
export function paneView(name: Pane | null): PaneView | null {
  const part = name && panes.get(name);
  return part
    ? bring(part, () => {
        if (S.pane === name) S.pane = null;
      })
    : null;
}
export function pageView(name: FullPage | null): ComponentType | null {
  const part = name && pages.get(name);
  return part
    ? bring(part, () => {
        if (S.full === name) act('shut');
      })
    : null;
}
/** Brings every part in while nothing else happens, so the first tap finds it there and it works without a signal. */
export async function warmUp(): Promise<void> {
  for (const part of [...panes.values(), ...pages.values()])
    if (!part.value) part.value = (await part.load().catch(() => null)) as never;
}
