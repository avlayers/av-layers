/** Keyboard focus after a draw: into a page or pane that opens, into a field that asks for input, and back to the opener on closing. */
import { render } from '../core/frames.ts';
import { isBeside, isWide } from '../core/size.ts';
import { S } from '../core/state.ts';

const FOCUSABLE = ':is(button, a, input, textarea, [tabindex="0"])';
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

const targetOf = (el: Element): Target => {
  const { act, mark } = el instanceof HTMLElement ? el.dataset : {};
  const quoted = (text: string): string => `"${text.replace(/["\\]/g, '\\$&')}"`;
  if (act) return { el, selector: `[data-act=${quoted(act)}]` };
  return { el, selector: mark ? `[data-mark=${quoted(mark)}]` : null };
};
const findAgain = (root: HTMLElement, target: Target | null): Element | null => {
  if (!target || target.el.isConnected) return target?.el ?? null;
  return target.selector === null ? null : root.querySelector(target.selector);
};
const focusOn = (el: Element | null | undefined): void => {
  if (el instanceof HTMLElement) el.focus({ preventScroll: true });
};
/** The element that scrolls gets the focus, so the keys that scroll work at once. */
function focusOnPage(opened: HTMLElement): void {
  const scroller = opened.querySelector<HTMLElement>(':scope > [data-scroll]');
  if (scroller) scroller.tabIndex = -1;
  focusOn(scroller ?? opened);
}
/** The head of the open pane, or its first control. */
function paneStart(root: HTMLElement): Element | null {
  const body = root.querySelector('[data-pane-page]:not([data-ghost], [data-pane-page="none"])') ?? root;
  return body.querySelector('.head') ?? body.querySelector(FOCUSABLE);
}
/** Everything beside a page is out of reach, except status messages. */
function holdBeside(app: Element): void {
  for (const el of app.children) {
    const isOwn = el === page || el.matches('.page-veil,[role=status],[data-ghost]');
    if (el instanceof HTMLElement && !isOwn) el.inert = page !== null;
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
/** The open pane and what it is about. A big screen keeps its lists beside the pane, so there the focus stays in them. */
const paneNow = (): string => (S.pane === null || isWide() ? '' : `${S.pane}|${S.site?.id ?? ''}`);

/** Call it before a draw, and what it returns after. */
export function followFocus(root: HTMLElement): () => void {
  const before = targetOf(document.activeElement ?? document.body);
  return () => {
    const [lastPage, lastPane] = [page, pane];
    page = root.querySelector<HTMLElement>('.page:not([data-ghost])');
    pane = paneNow();
    holdBeside(root.firstElementChild!);
    if (page && !lastPage) pageOpener = before;
    if (pane && !lastPane) paneOpener = before;
    const isLost = !before.el.isConnected || before.el === document.body;

    if (focusOnField(root)) return;
    if (page && page !== lastPage) focusOnPage(page);
    else if (page) return;
    else if (lastPage) focusOn(findAgain(root, pageOpener) ?? paneStart(root));
    else if (pane && pane !== lastPane) focusOn(paneStart(root));
    else if (!isLost) return;
    else if (lastPane && !pane) focusOn(findAgain(root, paneOpener));
    else if (before.el !== document.body) focusOn(findAgain(root, before) ?? paneStart(root));
  };
}
/** A control below the edge of the pane raises it, or the browser would scroll the head away. */
export function listenFocus(root: HTMLElement): void {
  root.addEventListener('focusin', ({ target }) => {
    if (S.tall || isBeside() || !(target as Element).closest('[data-later]')) return;
    S.tall = true;
    render();
  });
}
