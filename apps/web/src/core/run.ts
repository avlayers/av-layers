/** Commands in, screens out. A command is a name and one text argument (`open:elfer`), so markup, keys, links and tests all speak the same way. */
import type { Pos } from '@av/pilot';
import type { IconName } from '@av/tokens/icons';
import { S, type Message } from './state.ts';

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
/** `name:argument`, in the markup of commands and of sliders. */
export function split(text: string): readonly [name: string, arg: string] {
  const at = text.indexOf(':');
  return at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)];
}
/** A position in a command, `x,y`, or null where the text is none. */
export function positionIn(text: string): Pos | null {
  const [x = NaN, y = NaN, ...more] = text.split(',').map(Number);
  return Number.isFinite(x) && Number.isFinite(y) && !more.length ? [x, y] : null;
}
export const isCommand = (text: string): boolean => {
  const [name] = split(text);
  return commands.has(name) || absent.has(name);
};

let paint: () => void = () => {};
let isAsked = false;
/** What draws the screen; called at most once per frame. */
export function drawWith(draw: () => void): void {
  paint = draw;
}
/** Draws what was asked for at once, while the tap that asked still counts: only then an iPhone opens its keyboard for a field. */
export function drawNow(): void {
  if (!isAsked) return;
  isAsked = false;
  paint();
}
export function render(): void {
  if (isAsked) return;
  isAsked = true;
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(drawNow);
  else queueMicrotask(drawNow);
}
const tasks = new Set<() => void>();
/** Runs before every draw of the page, from the moment its part of the app has loaded. */
export function beforeDraw(task: () => void): void {
  tasks.add(task);
}
export const prepare = (): void => {
  for (const task of tasks) task();
};

type Watcher = (name: string, arg: string) => void;
const watchers = new Set<Watcher>();
/** Hears every command after it ran, for the link in the address bar and for tests. */
export function watch(listener: Watcher): () => void {
  watchers.add(listener);
  return () => watchers.delete(listener);
}

/** The command that waits for the part it belongs to. A newer one takes its place. */
let awaited: string | null = null;
export const isWaiting = (): boolean => awaited !== null;
export function act(text: string): void {
  const [name, arg] = split(text);
  const command = commands.get(name);
  if (!command) {
    fetchThenAct(name, text);
    return;
  }
  command(arg);
  for (const listener of watchers) listener(name, arg);
  render();
}
function fetchThenAct(name: string, text: string): void {
  const load = absent.get(name);
  if (!load) throw new Error(`Unknown command ${name}`);
  awaited = text;
  render();
  const arrive = (run: () => void) => (): void => {
    if (awaited !== text) return;
    awaited = null;
    run();
    render();
  };
  load().then(
    arrive(() => act(text)),
    arrive(() => sorry('off', 'It did not load'))
  );
}

/* ---- messages ---- */
/** How long a message stays, and one with a way back, ms. */
const STAYS_MS = { plain: 1700, undo: 5000 };
function say(message: Message): void {
  S.message = message;
  render();
  setTimeout(
    () => {
      if (S.message !== message) return;
      S.message = null;
      render();
    },
    message.undo ? STAYS_MS.undo : STAYS_MS.plain
  );
}
/** Something is done, or a word about it. */
export const tell = (icon: IconName, words: string, more: Pick<Message, 'text' | 'undo'> = {}): void =>
  say({ icon, words, done: true, ...more });
/** The same for what did not work. */
export const sorry = (icon: IconName, words: string): void => say({ icon, words, done: false });
