/** Keyboard focus after a draw: into a page or pane that opens, into a field that asks for input, and back to the opener on closing. */
import { render } from '../core/frames.ts';
import { findPresent } from '../core/present.ts';
import { isPaneBeside, isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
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
const NAMES = { act: 'data-act', slide: 'data-slide', mark: 'data-mark' } as const;
function targetOf(el: Element): Target {
  const { dataset } = el as Control;
  const name = (Object.keys(NAMES) as (keyof typeof NAMES)[]).find(key => dataset[key]);
  if (!name) return { el, selector: null };
  return { el, selector: `[${NAMES[name]}="${dataset[name]!.replace(/["\\]/g, '\\$&')}"]` };
}
const findAgain = (root: HTMLElement, target: Target | null): Element | null => {
  if (!target || target.el.isConnected) return target?.el ?? null;
  return target.selector === null ? null : root.querySelector(target.selector);
};
const focusOn = (el: Element | null | undefined): void => (el as Control | null)?.focus({ preventScroll: true });
/** The scrolling element gets the focus, so the scroll keys work at once. */
function focusOnPage(opened: HTMLElement): void {
  const scroller = opened.querySelector<HTMLElement>(':scope > [data-scroll]');
  if (scroller) scroller.tabIndex = -1;
  focusOn(scroller ?? opened);
}
/** The head of the open pane, or its first control. */
function paneStart(root: HTMLElement): Element | null {
  const body = findPresent(root, '[data-pane-page]:not([data-pane-page="none"])') ?? root;
  return body.querySelector('.head') ?? body.querySelector(FOCUSABLE);
}
/** While a page is open everything else is inert, except status messages. Below a pane that covers it, the map is. */
function setInert(app: Element): void {
  const isMapHidden = hidesMap();
  for (const el of app.children) {
    const isOwn = el === page || el.matches('.page-veil,[role=status],[data-leaving]');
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
/** The open pane and its place. */
const paneNow = (): string => (S.pane === null ? '' : `${S.pane}|${S.site?.id ?? ''}`);

/** Without a page: into a pane that opens, back to the opener of one that closes, or to an element that the draw has replaced. */
function focusInPane(root: HTMLElement, before: Target, lastPane: string): void {
  const hadNone = before.el === document.body;
  /* in the wide layout the lists stay beside the pane and keep the focus */
  if (pane && pane !== lastPane && (hadNone || !isWide())) {
    focusOn(paneStart(root));
    return;
  }
  /* a browser also takes the focus from an element that is moved to another place in its list */
  if (!hadNone && document.activeElement === before.el) return;
  if (lastPane && !pane) focusOn(findAgain(root, paneOpener));
  else if (!hadNone) focusOn(findAgain(root, before) ?? paneStart(root));
}
/** Call it before a draw, and its result after the draw. */
export function followFocus(root: HTMLElement): () => void {
  const before = targetOf(document.activeElement ?? document.body);
  return () => {
    const [lastPage, lastPane] = [page, pane];
    page = findPresent(root, '.page');
    pane = paneNow();
    setInert(root.firstElementChild!);
    if (page && !lastPage) pageOpener = before;
    if (pane && !lastPane) paneOpener = before;
    if (focusOnField(root)) return;
    /* a search result opens a pane in place of the page */
    const opensPane = pane !== '' && pane !== lastPane;
    if (page && page !== lastPage) focusOnPage(page);
    else if (!page && lastPage) focusOn((opensPane ? null : findAgain(root, pageOpener)) ?? paneStart(root));
    else if (!page) focusInPane(root, before, lastPane);
  };
}
/** Focus on a control below the edge of the pane raises the pane. The browser would scroll its head away. */
export function listenFocus(root: HTMLElement): void {
  root.addEventListener('focusin', ({ target }) => {
    if (S.tall || isPaneBeside() || !(target as Element).closest('[data-later]')) return;
    S.tall = true;
    render();
  });
}
