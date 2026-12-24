/** Commands in, screens out. A command is a name and one text argument (`open:elfer`), so markup, keys, links and tests all speak the same way. */
import type { IconName } from '@av/tokens/icons';
import { S } from './state.ts';

type Command = (arg: string) => void;
const commands = new Map<string, Command>();
/** Adds commands. Each name has one owner. */
export function define(more: Readonly<Record<string, Command>>): void {
  for (const [name, command] of Object.entries(more)) {
    if (commands.has(name)) throw new Error(`Command ${name} is defined twice`);
    commands.set(name, command);
  }
}
const absent = new Map<string, () => Promise<unknown>>();
/** Commands of a part that loads on its first use: the first call brings the part in, then runs. */
export function defineLater(names: readonly string[], load: () => Promise<unknown>): void {
  for (const name of names) absent.set(name, load);
}
export const isCommand = (act: string): boolean => {
  const name = act.split(':', 1)[0]!;
  return commands.has(name) || absent.has(name);
};

let paint: () => void = () => {};
let queued = false;
/** What draws the screen; called at most once per frame. */
export function drawWith(draw: () => void): void {
  paint = draw;
}
export function render(): void {
  if (queued) return;
  queued = true;
  const run = () => {
    queued = false;
    paint();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else queueMicrotask(run);
}

const watchers = new Set<(name: string, arg: string) => void>();
/** Hears every command after it ran, for the link in the address bar and for tests. */
export function watch(listener: (name: string, arg: string) => void): () => void {
  watchers.add(listener);
  return () => watchers.delete(listener);
}

export function act(text: string): void {
  const at = text.indexOf(':');
  const name = at < 0 ? text : text.slice(0, at);
  const arg = at < 0 ? '' : text.slice(at + 1);
  const command = commands.get(name);
  if (!command) {
    const load = absent.get(name);
    if (!load) throw new Error(`Unknown command ${name}`);
    load().then(
      () => {
        absent.delete(name);
        act(text);
      },
      () => {
        sorry('off');
      }
    );
    return;
  }
  command(arg);
  for (const listener of watchers) listener(name, arg);
  render();
}

const tasks = new Set<() => void>();
/** Runs before every draw of the page, from the moment its part of the app has loaded. */
export function beforeDraw(task: () => void): void {
  tasks.add(task);
}
export const prepare = (): void => {
  for (const task of tasks) task();
};

let shown = 0;
function say(one: NonNullable<typeof S.toast>): void {
  const id = ++shown;
  S.toast = one;
  render();
  setTimeout(() => {
    if (id === shown) {
      S.toast = null;
      render();
    }
  }, 1700);
}
/** One short line over the map that leaves by itself: done, or a word about it. */
export const toast = (icon: IconName, text?: string): void => {
  say({ icon, done: true, ...(text ? { text } : {}) });
};
/** The same for what did not work. */
export const sorry = (icon: IconName): void => {
  say({ icon, done: false });
};
