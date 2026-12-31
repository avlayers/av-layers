/** Commands, as `name:argument`. Markup, keyboard shortcuts, links and tests use the same ones. */
import type { Pos } from '@av/pilot';
import type { ArgumentOf, Command, CommandName } from './commands.ts';
import { render } from './frames.ts';
import type { SignName } from './design.ts';
import { S, type Message, type State } from './state.ts';

type Run = (arg: string) => void;
const commands = new Map<string, Run>();
export function define(more: { readonly [N in CommandName]?: (arg: ArgumentOf<N>) => void }): void {
  for (const [name, command] of Object.entries(more as Readonly<Record<string, Run>>)) {
    if (commands.has(name)) throw new Error(`Command ${name} is defined twice`);
    commands.set(name, command);
  }
}
type Load = () => Promise<unknown>;
const parts = new Map<string, Load>();
/** Commands of a part that loads on first use. The first call loads it, then runs. */
export function defineLazy(names: readonly CommandName[], load: Load): void {
  for (const name of names) parts.set(name, load);
}
/** @internal */
export const lazyCommands = (): ReadonlyMap<string, Load> => parts;
let loadAll: Load | null = null;
/** Loads every part, for commands without an entry of their own. */
export function defineRest(load: Load): void {
  loadAll = load;
}
/** Splits `name:argument`. */
export function splitCommand(text: string): readonly [name: string, arg: string] {
  const at = text.indexOf(':');
  return at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)];
}
/** The position in a command, as `x,y`; null for any other text. */
export function positionIn(text: string): Pos | null {
  const [x = NaN, y = NaN, ...more] = text.split(',').map(Number);
  return Number.isFinite(x) && Number.isFinite(y) && !more.length ? [x, y] : null;
}
/** The one of `ids` with this name. Any other text is an error in the markup. */
export function named<T extends string>(ids: readonly T[], text: string): T {
  const id = ids.find(one => one === text);
  if (id === undefined) throw new Error(`Unknown name ${text}`);
  return id;
}
/** Whether a command is defined in the parts that are loaded. */
export const isCommand = (text: string): boolean => commands.has(splitCommand(text)[0]);

const tasks = new Set<() => void>();
/** Runs a task before every draw. */
export function beforeDraw(task: () => void): void {
  tasks.add(task);
}
export const runBeforeDraw = (): void => {
  for (const task of tasks) task();
};

type Watcher = (name: string, arg: string) => void;
const watchers = new Set<Watcher>();
/** Calls back after every command. Returns a function that stops it. */
export function watch(listener: Watcher): () => void {
  watchers.add(listener);
  return () => watchers.delete(listener);
}

/** The command whose part is loading. A newer one that has to load too takes its place. */
let pending: string | null = null;
/** Whether this command waits for its part, or any at all. */
export const isLoadingCommand = (text = pending): boolean => pending !== null && pending === text;
/** Runs a command that the page has as text. */
export const actText = (text: string): void => act(text as Command);
export function act(text: Command): void {
  const [name, arg] = splitCommand(text);
  const command = commands.get(name);
  if (!command) {
    loadThenAct(name, text);
    return;
  }
  command(arg);
  for (const listener of watchers) listener(name, arg);
  render();
}
/** Whether the pilot has gone on from a pane, page or launch to another one. */
const isLeft = ({ pane, full, site }: Pick<State, 'pane' | 'full' | 'site'>): boolean =>
  S.pane !== pane || S.full !== full || (site !== null && S.site?.id !== site.id);
/** Runs a command once its part has loaded, unless what it was meant for is not open any more. */
function loadThenAct(name: string, text: Command): void {
  const load = parts.get(name) ?? loadAll;
  if (!load) throw new Error(`Unknown command ${name}`);
  pending = text;
  render();
  const { pane, full, site } = S;
  const finish = (run: () => void) => (): void => {
    if (pending !== text) return;
    pending = null;
    if (!isLeft({ pane, full, site })) run();
    render();
  };
  load().then(
    finish(() => {
      if (!isCommand(name)) throw new Error(`Command ${name} is not in the part that was loaded for it`);
      act(text);
    }),
    finish(toastNotLoaded)
  );
}

/* ---- messages ---- */
/** Duration of a message, ms; longer with an undo button. */
const DURATION_MS = { plain: 2200, undo: 5000 };
/** `undo` is the command of its undo button. */
export function toast(icon: SignName, words: string, undo?: Command): void {
  const message: Message = { icon, words, undo };
  S.message = message;
  render();
  setTimeout(
    () => {
      if (S.message !== message) return;
      S.message = null;
      render();
    },
    undo ? DURATION_MS.undo : DURATION_MS.plain
  );
}
/** A part of the app could not be loaded. */
export const toastNotLoaded = (): void => toast('off', 'Not loaded');
