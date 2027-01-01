/** The register of panes and full pages. Each loads on first use. */
import type { ComponentType } from 'preact';
import {
  act,
  closeRelief,
  inPane,
  lazy,
  loaded,
  S,
  type Command,
  type FullPage,
  type InPane,
  type Lazy,
  type RoutePage
} from '@av/state';

export interface PaneView {
  readonly Body: ComponentType<{ readonly w: number }>;
  /** Further buttons over the map: below the search, and on a phone above the pane on the left and the right. */
  readonly Corner?: ComponentType;
  readonly Left?: ComponentType;
  readonly Right?: ComponentType;
  /** Nothing else is on the screen: no other buttons, no legend and no time bar. It has one height. */
  readonly isAlone?: true;
  /** A part of it scrolls, not the whole pane. */
  readonly scrolls?: true;
  /** It also rests at half height, or with its head only. */
  readonly half?: true;
  readonly folds?: true;
  /** The page that opens when it is pulled above its height, if there is one now. */
  readonly firstPage?: () => RoutePage | null;
  /** Command of Ctrl+Z. */
  readonly undo?: Command;
  /** A step back ends the selection first. False if nothing is selected. */
  readonly deselect?: () => boolean;
}
interface ReliefParts {
  readonly Relief: ComponentType;
  readonly Compass: ComponentType;
}
let relief: Lazy<ReliefParts> | null = null;
/** The 3D view loads on first use. */
export const registerRelief = (load: () => Promise<ReliefParts>): void => {
  relief = lazy(load);
};
export const reliefView = (): ReliefParts | null => S.relief && relief && loaded(relief, closeRelief);

interface PagePart {
  /** For screen readers. */
  readonly name: string;
  readonly load: () => Promise<ComponentType>;
}
const panes = new Map<InPane, Lazy<PaneView>>();
const pages = new Map<FullPage, Lazy<ComponentType> & PagePart>();
export function registerPanes(parts: Readonly<Record<InPane, () => Promise<PaneView>>>): void {
  for (const [name, load] of Object.entries(parts)) panes.set(name as InPane, lazy(load));
}
export function registerPages(parts: Readonly<Record<FullPage, PagePart>>): void {
  for (const [id, { name, load }] of Object.entries(parts)) pages.set(id as FullPage, { ...lazy(load), name });
}
export const nameOfPage = (id: FullPage): string | undefined => pages.get(id)?.name;
/** Null while it loads. If loading fails the pane closes. */
export function paneView(name: InPane | null): PaneView | null {
  const part = name && panes.get(name);
  if (!part) return null;
  return loaded(part, () => {
    if (inPane() === name) act('leave');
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
/** Loads every pane and page. */
export async function fillAll(): Promise<void> {
  for (const part of panes.values()) await fill(part);
  for (const part of pages.values()) await fill(part);
}
