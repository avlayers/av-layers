/** Errors in the markup of a screen. */
import { isCommand } from '@av/state';

/** The text around an element, to find it. */
const around = (text: string, at: number): string => text.slice(Math.max(0, at - 60), at + 30);
const all = (root: ParentNode, query: string): readonly HTMLElement[] => [...root.querySelectorAll<HTMLElement>(query)];

const leftovers = (html: string): string[] =>
  [...html.matchAll(/NaN|undefined|null|Infinity|\[object \w+\]/g)].map(
    ({ 0: bad, index }) => `${bad} in ${around(html, index)}`
  );
const brokenPaths = (html: string): string[] =>
  [...html.matchAll(/\sd="([^"]+)"/g)].flatMap(([, d]) =>
    /^\s*[Mm]/.test(d!) ? [] : [`a path without a start: ${d!.slice(0, 60)}`]
  );
const deadCommands = (root: ParentNode): string[] =>
  all(root, '[data-act],[data-key-act],button[data-mark]').flatMap(({ dataset }) => {
    const text = dataset['act'] ?? dataset['keyAct'] ?? dataset['mark'] ?? '';
    return isCommand(text) ? [] : [`no command ${text}`];
  });
const nameOf = (el: HTMLElement): string =>
  el.getAttribute('aria-label') ?? (el.textContent.trim() || (el.getAttribute('placeholder') ?? ''));
const nameless = (root: ParentNode): string[] =>
  all(root, 'button,a,[role=button],input,textarea,select')
    .filter(el => !el.closest('[aria-hidden=true],label') && !nameOf(el))
    .map(el => `no name: ${el.outerHTML.slice(0, 120)}`);
/** Voice control finds a button by its visible words, so its name has to contain them. */
function misnamed(root: ParentNode): string[] {
  return all(root, 'button[aria-label],a[aria-label]').flatMap(el => {
    const label = el.getAttribute('aria-label')!.toLowerCase();
    const words = [...el.querySelectorAll('*'), el]
      .filter(part => !part.closest('svg,.sr-only,small'))
      .flatMap(({ childNodes }) => [...childNodes].filter(({ nodeType }) => nodeType === Node.TEXT_NODE))
      .flatMap(({ textContent }) => textContent!.toLowerCase().split(/\s+/))
      .filter(word => /[a-z]{2}/.test(word));
    return words.every(word => label.includes(word)) ? [] : [`shows ${words.join(' ')}, named ${label}`];
  });
}
const outOfRange = (root: ParentNode): string[] =>
  all(root, '[role=slider]').flatMap(el => {
    const [from, now, to] = ['min', 'now', 'max'].map(name => Number(el.getAttribute(`aria-value${name}`) ?? NaN));
    return from! <= now! && now! <= to! ? [] : [`${el.getAttribute('aria-label')}: ${now} in ${from} to ${to}`];
  });
const emptyHeadings = (root: ParentNode): string[] =>
  all(root, 'h1,h2,h3')
    .filter(el => !el.textContent.trim() && !el.querySelector('input'))
    .map(el => `empty heading in ${el.parentElement!.className}`);
function doubleIds(root: ParentNode): string[] {
  const seen = new Set<string>();
  return all(root, '[id]').flatMap(({ id }) => {
    const isTwice = seen.has(id);
    seen.add(id);
    return isTwice ? [`id twice: ${id}`] : [];
  });
}
/** Facts that only a long press shows: screen readers find them in the element, beside it or in its name. Inside a drawing a hold explains its marks. */
function heldOnly(root: ParentNode): string[] {
  /** What a screen reader finds: the text without its hidden parts, and the names. */
  function words(el: Element | null): string[] {
    if (!el) return [];
    const heard = el.cloneNode(true) as Element;
    for (const hidden of heard.querySelectorAll('[aria-hidden=true]')) hidden.remove();
    return [
      heard.textContent,
      ...[el, ...el.querySelectorAll('[aria-label]')].map(one => one.getAttribute('aria-label') ?? '')
    ];
  }
  return all(root, '[data-hold]').flatMap(el => {
    if (el.parentElement?.closest('svg')) return [];
    const hold = el.dataset['hold']!;
    const near = [el, el.previousElementSibling, el.nextElementSibling, el.closest('[aria-label]')].flatMap(words);
    return near.some(text => text.includes(hold)) ? [] : [`only a long press says ${hold}`];
  });
}
const nested = (root: ParentNode): string[] =>
  all(root, 'button button, button a, a button').map(el => `button in a button: ${el.outerHTML.slice(0, 80)}`);

export function faults(root: HTMLElement): string[] {
  const html = root.innerHTML;
  return [
    ...new Set([
      ...leftovers(html),
      ...brokenPaths(html),
      ...deadCommands(root),
      ...nameless(root),
      ...misnamed(root),
      ...outOfRange(root),
      ...emptyHeadings(root),
      ...doubleIds(root),
      ...heldOnly(root),
      ...nested(root)
    ])
  ];
}
