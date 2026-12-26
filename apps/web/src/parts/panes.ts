/** The register of panes and full pages. Each loads on first use. */
import type { ComponentType } from 'preact';
import { lazy, loaded, type Lazy } from '../core/lazy.ts';
import { closePane } from '../core/navigation.ts';
import { act } from '../core/run.ts';
import { S, type FullPage, type Pane } from '../core/state.ts';

export interface PaneView {
  readonly Body: ComponentType<{ readonly w: number }>;
  /** Further buttons over the map: below the search, and above the pane on the left. */
  readonly Corner?: ComponentType;
  readonly Left?: ComponentType;
  /** The map has no other buttons and no legend. */
  readonly isAlone?: true;
  /** Without the time bar. */
  readonly timeless?: true;
  /** Its height cannot be changed. */
  readonly fixed?: true;
  /** Its week is a row for each day below the content. */
  readonly weekRows?: true;
  /** A part of it scrolls, not the whole pane. */
  readonly scrolls?: true;
  /** It also rests at half height, or with its head only. */
  readonly half?: true;
  readonly folds?: true;
  /** Command of Ctrl+Z. */
  readonly undo?: string;
  /** A step back ends the selection first. False if nothing is selected. */
  readonly deselect?: () => boolean;
}
interface PagePart {
  /** For screen readers. */
  readonly name: string;
  readonly load: () => Promise<ComponentType>;
}
const panes = new Map<Pane, Lazy<PaneView>>();
const pages = new Map<FullPage, Lazy<ComponentType> & PagePart>();
export function registerPanes(parts: Readonly<Record<Pane, () => Promise<PaneView>>>): void {
  for (const [name, load] of Object.entries(parts)) panes.set(name as Pane, lazy(load));
}
export function registerPages(parts: Readonly<Record<FullPage, PagePart>>): void {
  for (const [id, { name, load }] of Object.entries(parts)) pages.set(id as FullPage, { ...lazy(load), name });
}
export const nameOfPage = (id: FullPage): string | undefined => pages.get(id)?.name;
/** Null while it loads. If loading fails the pane closes. */
export function paneView(name: Pane | null): PaneView | null {
  const part = name && panes.get(name);
  if (!part) return null;
  return loaded(part, () => {
    if (S.pane === name) closePane();
  });
}
export function pageView(name: FullPage | null): ComponentType | null {
  const part = name && pages.get(name);
  if (!part) return null;
  return loaded(part, () => {
    if (S.full === name) act('shut');
  });
}
async function fill<T>(part: Lazy<T>): Promise<void> {
  part.value ??= await part.load().catch(() => null);
}
/** Loads every pane and page while the app is idle, so they open at once and work offline. */
export async function warmUp(): Promise<void> {
  for (const part of panes.values()) await fill(part);
  for (const part of pages.values()) await fill(part);
}
