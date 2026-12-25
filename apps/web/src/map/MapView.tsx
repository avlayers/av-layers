/** The map on the page, and its input. */
import { useEffect, useRef } from 'preact/hooks';
import { Stage, type Ground } from '@av/map';
import type { LandName } from '@av/tokens';
import { onBeat, render } from '../core/frames.ts';
import { isStill } from '../core/motion.ts';
import { act, define, positionIn } from '../core/run.ts';
import { isDarkMap, S } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { covered, leavesNoMap, onCover } from '../parts/pane/index.ts';
import { setScreen, stopFlight } from './camera.ts';
import { shownLayer } from './layers.ts';
import { photoNow } from './photo.ts';
import { paint } from './scene.tsx';
import { openTool } from './tools.ts';

type CreateGround = (look: LandName) => Promise<Ground>;
let createGround: CreateGround | null = null;
let stage: Stage | null = null;
/** MapLibre for the real land, a canvas for the sample. */
export const setGround = (make: CreateGround): void => {
  createGround = make;
};
export const mapStage = (): Stage | null => stage;

/** The open tool handles a tap or a long press. Without one it opens the forecast there. */
function touch(kind: 'tap' | 'hold', text: string): void {
  const at = positionIn(text);
  const own = openTool()?.[kind];
  if (at && own) own(at);
  else act(`here:${text}`);
}
define({
  tap(text) {
    if (S.naming) act('named');
    else touch('tap', text);
  },
  hold: text => touch('hold', text)
});
/** The map keeps its place below a pane that covers it. */
function follow(below: number, beside: number): void {
  if (stage && !leavesNoMap(below, stage.size.h)) stage.cover(below, beside);
}
function create(): Stage {
  const made = new Stage(
    S.map,
    {
      tap: at => act(`tap:${at.join()}`),
      longPress: at => act(`hold:${at.join()}`),
      pressMark({ dataset: { mark } }) {
        if (mark) act(mark);
      },
      startDrag: (mark, at) => openTool()?.take?.(mark?.dataset['id'] ?? null, at) ?? null,
      moved() {
        stopFlight();
        S.frame = null;
      },
      settled: render,
      isStill
    },
    paint
  );
  setScreen({
    get size() {
      return made.size;
    },
    get range() {
      return made.range;
    },
    redraw: () => made.redraw()
  });
  onCover(follow);
  onBeat(() => made.redraw());
  void createGround?.(S.theme).then(ground => {
    made.use(ground);
    shownLook = '';
    render();
  });
  return made;
}

/** The look of the land, which also changes when its pictures do. */
let shownLook = '';
let shownColours = '';
/** When this changes, the coloured layer cross-fades. */
const coloursKey = (): string => [shownLayer(), S.model, dayOf(S.t)].join();
/** Runs after every render of the page. */
export function syncMap(): void {
  if (!stage) return;
  const photo = photoNow();
  const look = [S.theme, photo?.tiles, photo?.size].join();
  if (look !== shownLook) {
    shownLook = look;
    stage.land?.look(S.theme, photo);
  }
  const now = coloursKey();
  if (shownColours && now !== shownColours && !S.scrub && !S.play) stage.crossFade('colours');
  shownColours = now;
  stage.redraw();
}

export function MapView() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    stage ??= create();
    ref.current!.append(stage.el);
    stage.measure();
    follow(...covered());
  }, []);
  return <div class="map" data-look={isDarkMap() ? 'dark' : 'light'} ref={ref} />;
}
