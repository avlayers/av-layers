/** Everything wrong with the markup of a screen that a machine can see. */
import { isCommand } from '../src/core/run.ts';

/** Text around a place, to find it by. */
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
function doubleIds(root: ParentNode): string[] {
  const seen = new Set<string>();
  return all(root, '[id]').flatMap(({ id }) => {
    const isTwice = seen.has(id);
    seen.add(id);
    return isTwice ? [`id twice: ${id}`] : [];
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
      ...doubleIds(root),
      ...nested(root)
    ])
  ];
}
