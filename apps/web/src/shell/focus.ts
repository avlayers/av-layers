/** Keyboard focus after a draw: into a page or pane that opens, into a field that asks for input, and back to the opener on closing. */
import { isWide, S } from '@av/state';
import { findPresent } from '../dom/present.ts';
import { hidesMap } from '../parts/pane/index.ts';

const FOCUSABLE = ':is(button, a, input, textarea, [tabindex="0"])';
/** Controls are in the page and in drawings. */
type Control = HTMLElement | SVGElement;
/** An element, and the selector that finds it again when a draw has replaced it. */
interface Target {
  readonly el: Element;
  readonly selector: string | null;
}
/** What opened the first page, and what opened the pane. */
let pageOpener: Target | null = null;
let paneOpener: Target | null = null;
/** The page, the pane and the input field after the last draw. */
let page: HTMLElement | null = null;
let pane = '';
let field: HTMLInputElement | null = null;

/** What identifies a control: its command, its slider or its mark. */
const NAMES = ['data-act', 'data-slide', 'data-mark'];
function targetOf(el: Element): Target {
  for (const name of NAMES) {
    const value = el.getAttribute(name);
    if (value) return { el, selector: `[${name}="${CSS.escape(value)}"]` };
  }
  /* the value of a dial, beside its buttons */
  const slide = el.matches('[role=slider]') ? el.parentElement?.getAttribute('data-slide') : null;
  return { el, selector: slide ? `[data-slide="${CSS.escape(slide)}"] > [role=slider]` : null };
}
const findAgain = (root: HTMLElement, target: Target | null): Element | null => {
  if (!target || target.el.isConnected) return target?.el ?? null;
  return target.selector === null ? null : root.querySelector(target.selector);
};
/** The scrolling list of an element, and the place in it of the row that holds the element. */
type Row = readonly [list: Element | null, at: number];
const rowOf = (el: Element): Row => {
  const list = el.closest('[data-scroll]');
  return [list, [...(list?.children ?? [])].findIndex(row => row.contains(el))];
};
/** After its control went: the last control (a delete) of the row in its place or above it, or else the list. */
function inPlaceOf([list, at]: Row): Element | null {
  if (!list?.isConnected || at < 0) return null;
  for (const row of [list.children[at], list.children[at - 1]]) {
    const controls = row?.querySelectorAll(FOCUSABLE);
    if (controls?.length) return controls[controls.length - 1]!;
  }
  (list as HTMLElement).tabIndex = -1;
  return list;
}
const focusOn = (el: Element | null | undefined): void => (el as Control | null)?.focus({ preventScroll: true });
/** The scrolling element gets the focus, so the scroll keys work at once. One that Tab reaches keeps its place. */
function focusOnPage(opened: HTMLElement): void {
  const scroller = opened.querySelector<HTMLElement>(':scope > [data-scroll]');
  if (scroller && !scroller.hasAttribute('tabindex')) scroller.tabIndex = -1;
  focusOn(scroller ?? opened);
}
/** The head of the open pane, or its first control. */
function paneStart(root: HTMLElement): Element | null {
  const body = findPresent(root, '[data-pane-page]:not([data-pane-page="none"])') ?? root;
  return body.querySelector('.head') ?? body.querySelector(FOCUSABLE);
}
/** While a page is open everything below it is inert. Below a pane that covers it, the map is. */
function setInert(app: Element): void {
  const isMapHidden = hidesMap();
  for (const el of app.children) {
    const isOwn = el === page || el.matches('.page-veil,[role=status]:not(.signal),[data-leaving]');
    if (el instanceof HTMLElement && !isOwn) el.inert = page !== null || (isMapHidden && el.matches('.map,.corner'));
  }
}
/** A field with `data-focus` gets the focus once, with its text selected. */
function focusOnField(root: HTMLElement): boolean {
  const last = field;
  field = root.querySelector<HTMLInputElement>('[data-focus]');
  if (!field || field === last) return false;
  focusOn(field);
  field.select();
  return true;
}
/** What has opened last: the layer picker, or a pane and its place. */
function paneNow(): string {
  if (S.isPicking) return 'layers';
  return S.pane === null ? '' : `${S.pane}|${S.site?.id ?? ''}`;
}

/** Without a page: into a pane that opens, back to the opener of one that closes, or to an element that the draw has replaced. */
function focusInPane(root: HTMLElement, before: Target, lastPane: string, row: Row): void {
  const hadNone = before.el === document.body;
  /* in the wide layout the lists stay beside the pane and keep the focus */
  if (pane && before.el.closest('[inert]')) {
    focusOn(root.querySelector('.head [aria-expanded=false],.grab[aria-expanded=false]') ?? paneStart(root));
    return;
  }
  if (pane && pane !== lastPane && (hadNone || !isWide())) {
    focusOn(paneStart(root));
    return;
  }
  /* a browser also takes the focus from an element that is moved to another place in its list */
  if (!hadNone && document.activeElement === before.el) return;
  if (lastPane && !pane) focusOn(findAgain(root, paneOpener));
  else if (!hadNone) focusOn(findAgain(root, before) ?? inPlaceOf(row) ?? paneStart(root));
}
/** Call it before a draw, and its result after the draw. */
export function followFocus(root: HTMLElement): () => void {
  const before = targetOf(document.activeElement ?? document.body);
  const row = rowOf(before.el);
  return () => {
    const [lastPage, lastPane] = [page, pane];
    page = findPresent(root, '.page');
    pane = paneNow();
    setInert(root.firstElementChild!);
    if (page && !lastPage) pageOpener = before;
    if (pane && !lastPane) paneOpener = before;
    if (focusOnField(page ?? root)) return;
    /* a search result opens a pane in place of the page */
    const opensPane = pane !== '' && pane !== lastPane;
    if (page && page !== lastPage) focusOnPage(page);
    else if (!page && lastPage) focusOn((opensPane ? null : findAgain(root, pageOpener)) ?? paneStart(root));
    else if (!page) focusInPane(root, before, lastPane, row);
    else if (!before.el.isConnected) focusOn(findAgain(page, before) ?? field ?? inPlaceOf(row) ?? page);
  };
}
