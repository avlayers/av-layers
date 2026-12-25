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
const pages = new Map<FullPage, Later<ComponentType> & { readonly name: string }>();
export const pane = (name: Pane, load: () => Promise<PaneView>): void => {
  panes.set(name, later(load));
};
/** `name` is what a screen reader calls it. */
export const page = (id: FullPage, name: string, load: () => Promise<ComponentType>): void => {
  pages.set(id, { ...later(load), name });
};
export const nameOfPage = (id: FullPage): string | undefined => pages.get(id)?.name;
/** null while it loads. One that does not come closes itself. */
export function paneView(name: Pane | null): PaneView | null {
  const part = name && panes.get(name);
  if (!part) return null;
  return bring(part, () => {
    if (S.pane === name) S.pane = null;
  });
}
export function pageView(name: FullPage | null): ComponentType | null {
  const part = name && pages.get(name);
  if (!part) return null;
  return bring(part, () => {
    if (S.full === name) act('shut');
  });
}
async function fill<T>(part: Later<T>): Promise<void> {
  part.value ??= await part.load().catch(() => null);
}
/** Brings every part in while nothing else happens, so the first tap finds it there and it works without a signal. */
export async function warmUp(): Promise<void> {
  for (const part of panes.values()) await fill(part);
  for (const part of pages.values()) await fill(part);
}
