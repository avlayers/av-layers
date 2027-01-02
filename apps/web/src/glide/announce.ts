/**
 * What a screen reader says after a change of the glide settings: once, when the change settles, and not on every step of a drag. A drag
 * that pauses longer than `SETTLE_MS` speaks in the pause.
 */
import { render } from '@av/state';
import { judged } from '../parts/Head.tsx';
import { glideNow } from './model.ts';
import { glideReason } from './texts.ts';

/** What to say: the value and the verdict, or only the verdict because the reader speaks the value of a focused slider itself. */
export type Say = 'value' | 'verdict';
/** The change is over after this pause, ms. */
const SETTLE_MS = 700;
/** While the verdict is loading, ask again after this, and give up on it `PATIENCE_MS` after the changes stopped. */
const AGAIN_MS = 300;
const PATIENCE_MS = 3000;
/** The words stay this long, so that a swipe later does not find them. */
const SHOWN_MS = 4000;

let words = '';
let timer: ReturnType<typeof setTimeout> | undefined;

function show(text: string): void {
  clearTimeout(timer);
  words = text;
  timer = text ? setTimeout(() => show(''), SHOWN_MS) : undefined;
  render();
}
/** The verdict in words, null while it is loading, or '' if there is none. */
function verdict(): string | null {
  const now = glideNow();
  if (!now) return '';
  if (now.waiting) return null;
  return judged(now, glideReason(now)).text ?? '';
}
function speak(say: Say, value: () => string, since: number): void {
  const call = verdict();
  if (call === null && performance.now() - since < PATIENCE_MS) {
    timer = setTimeout(() => speak(say, value, since), AGAIN_MS);
    return;
  }
  show([say === 'value' ? value() : '', call ?? ''].filter(Boolean).join(', '));
}
/** A setting changed. What it says comes when the changes stop; until then the last words are gone, so the same words are said again. */
export function announce(say: Say, value: () => string = () => ''): void {
  clearTimeout(timer);
  words = '';
  timer = setTimeout(() => speak(say, value, performance.now()), SETTLE_MS);
}
export function resetAnnouncement(): void {
  clearTimeout(timer);
  timer = undefined;
  words = '';
}
/** The words for the status of the pane, which is always there while the pane is, so that its changes are spoken. */
export const announced = (): string => words;
