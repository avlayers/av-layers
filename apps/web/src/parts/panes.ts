/** The register of panes and full pages. Each loads on first use. */
import type { ComponentType } from 'preact';
import {
  act,
  closeRelief,
  inPane,
  render,
  S,
  stillHere,
  toastNotLoaded,
  type Command,
  type FullPage,
  type InPane,
  type RoutePage
} from '@av/state';
import type { Part } from './lazy.ts';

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
export interface Views {
  readonly panes: Readonly<Record<InPane, Part<PaneView>>>;
  readonly pages: Readonly<Record<FullPage, { readonly name: string; readonly view: Part<ComponentType> }>>;
  readonly relief: Part<ReliefParts>;
}
let registry: Views;
export function registerViews(views: Views): void {
  registry = views;
}
export const nameOfPage = (id: FullPage): string | undefined => registry?.pages[id].name;
export const reliefView = (): ReliefParts | null => S.relief && registry.relief.value;
export const paneView = (name: InPane | null): PaneView | null => name && registry.panes[name].value;
export const pageView = (name: FullPage | null): ComponentType | null => name && registry.pages[name].view.value;

const opening = new Set<Part<unknown>>();
function prepare(view: Part<unknown>, close: () => void): void {
  if (view.value || opening.has(view)) return;
  opening.add(view);
  const current = stillHere();
  const finish = () => {
    opening.delete(view);
    render();
  };
  view.load().then(finish, () => {
    finish();
    if (!current()) return;
    close();
    toastNotLoaded();
  });
}
/** The app starts the imports before render. Layout, Back and JSX only read the resulting descriptors. */
export function prepareViews(): void {
  const { panes, pages, relief } = registry;
  const pane = inPane();
  if (pane) prepare(panes[pane], () => act('leave'));
  if (S.full) prepare(pages[S.full].view, () => act('shut'));
  if (S.relief) prepare(relief, closeRelief);
}
