/** Commands, as `name:argument`. Markup, keyboard shortcuts, links and tests use the same ones. */
import type { Pos } from '@av/pilot';
import type { ArgumentOf, Command, CommandName } from './commands.ts';
import { render } from './frames.ts';
import type { SignName } from './design.ts';
import { stillHere } from './navigation.ts';
import { assign, S } from './state.ts';

type Run = (arg: string) => void;
const commands = new Map<string, Run>();
export function define(more: { readonly [N in CommandName]?: (arg: ArgumentOf<N>) => void }): void {
  for (const [name, command] of Object.entries(more as Readonly<Record<string, Run>>)) {
    if (commands.has(name)) throw new Error(`Duplicate command ${name}`);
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
export function beforeDraw(task: () => void): () => void {
  tasks.add(task);
  return () => tasks.delete(task);
}
let preparing = false;
/** Changes while preparing a draw are already visible to that draw. */
export function runBeforeDraw(prepare?: () => void): void {
  preparing = true;
  try {
    prepare?.();
    for (const task of tasks) task();
  } finally {
    preparing = false;
  }
}

/** Publish a typed patch synchronously. Continuous gestures can move just their followers. */
export function update<T extends object>(target: T, values: Partial<NoInfer<T>>, draw = render): void {
  assign(target, values);
  if (!preparing) draw();
}

type Watcher = (name: string, arg: string) => void;
const watchers = new Set<Watcher>();
/** Calls back after every command. Returns a function that stops it. */
export function watch(listener: Watcher): () => void {
  watchers.add(listener);
  return () => watchers.delete(listener);
}

/** The command whose part is loading. A newer one that has to load too takes its place. */
let pending: { text: string; current: () => boolean } | null = null;
/** Whether this command waits for its part, or any at all. */
export const isLoadingCommand = (text?: string): boolean =>
  !!pending && (!text || pending.text === text) && pending.current();
/** Runs a command that the page has as text. */
export const actText: (text: string) => void = dispatch;
/** A caller can bind a delayed command to a selection within the current view. */
export const act: (text: Command, stillSelected?: () => boolean) => void = dispatch;
function dispatch(text: string, stillSelected?: () => boolean): void {
  const [name, arg] = splitCommand(text);
  const command = commands.get(name);
  if (!command) {
    loadThenAct(name, text, stillSelected);
    return;
  }
  if (name === 'back' || pending?.text === text) pending = null;
  /* a failed command still draws what it changed; watchers hear only of commands that ran */
  try {
    command(arg);
    if (pending && !pending.current()) pending = null;
    for (const listener of watchers) listener(name, arg);
  } finally {
    render();
  }
}
/** Runs a command once its part has loaded, unless what it was meant for is not open any more. */
function loadThenAct(name: string, text: string, stillSelected?: () => boolean): void {
  const load = parts.get(name);
  if (!load) throw new Error(`Unknown command ${name}`);
  const here = stillHere();
  const request = { text, current: stillSelected ? () => here() && stillSelected() : here };
  pending = request;
  render();
  const finish = (run: () => void) => (): void => {
    if (pending !== request) return;
    pending = null;
    if (request.current()) run();
    render();
  };
  load().then(
    finish(() => {
      if (!commands.has(name)) throw new Error(`Missing lazy command ${name}`);
      dispatch(text);
    }),
    finish(toastNotLoaded)
  );
}

/* ---- messages ---- */
/** `undo` is the command of its undo button. */
export function toast(icon: SignName, words: string, undo?: Command): void {
  update(S, { message: { icon, words, undo } });
}
/** A part of the app could not be loaded. */
export const toastNotLoaded = (): void => {
  if (!S.message?.undo) toast('off', 'Not loaded');
};
