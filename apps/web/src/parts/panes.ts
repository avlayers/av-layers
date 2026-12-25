/** The register of panes and full pages. Each loads on first use. */
import type { ComponentType } from 'preact';
import { bring, later, type Later } from '../core/later.ts';
import { act } from '../core/run.ts';
import { S, type FullPage, type Pane } from '../core/state.ts';

export interface PaneView {
  readonly Body: ComponentType<{ readonly w: number }>;
  /** Buttons over the map, in the top corners and above the pane, in place of those of the map. */
  readonly Top?: ComponentType;
  readonly Low?: ComponentType;
  /** Without the time bar. */
  readonly timeless?: true;
  /** Its height cannot be changed. */
  readonly fixed?: true;
  /** The legend of the map is hidden while it is open. */
  readonly hidesLegend?: true;
  /** Its week is a row for each day below the content. */
  readonly weekRows?: true;
  /** A part of it scrolls, not the whole pane. */
  readonly scrolls?: true;
  /** It also rests at half height. */
  readonly half?: true;
  /** Command of the Escape key; `close` by default. */
  readonly back?: string;
}
const panes = new Map<Pane, Later<PaneView>>();
const pages = new Map<FullPage, Later<ComponentType> & { readonly name: string }>();
export const pane = (name: Pane, load: () => Promise<PaneView>): void => {
  panes.set(name, later(load));
};
/** `name` is for screen readers. */
export const page = (id: FullPage, name: string, load: () => Promise<ComponentType>): void => {
  pages.set(id, { ...later(load), name });
};
export const nameOfPage = (id: FullPage): string | undefined => pages.get(id)?.name;
/** Null while it loads. If loading fails the pane closes. */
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
/** Loads every pane and page while the app is idle, so they open at once and work offline. */
export async function warmUp(): Promise<void> {
  for (const part of panes.values()) await fill(part);
  for (const part of pages.values()) await fill(part);
}
