/** Puts the map on the page and gives its fingers their meaning. */
import { useEffect, useRef } from 'preact/hooks';
import { Stage, type Ground, type GroundLook } from '@av/map';
import { onBeat, render } from '../core/frames.ts';
import { act, define, positionIn } from '../core/run.ts';
import { S } from '../core/state.ts';
import { covered, onCover } from '../parts/pane/index.ts';
import { setScreen, stopFlight } from './camera.ts';
import { isDarkMap, paint } from './scene.tsx';
import { openTool } from './tools.ts';

let makeGround: ((look: GroundLook) => Promise<Ground>) | null = null;
let stage: Stage | null = null;
/** The host says what the land is: MapLibre for the real one, a sheet for the sample. */
export const useGround = (make: (look: GroundLook) => Promise<Ground>): void => {
  makeGround = make;
};
export const mapStage = (): Stage | null => stage;

/** What a finger on the ground means is up to the open tool; without one it asks for the forecast there. */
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
/** A pane that leaves less of the map than this covers it: the map stays as it was, px. */
const LEAST_FREE = 40;
function follow(below: number, beside: number): void {
  if (stage && below < stage.size.h - LEAST_FREE) stage.cover(below, beside);
}
function create(): Stage {
  const made = new Stage(
    S.map,
    {
      tap: at => act(`tap:${at.join()}`),
      hold: at => act(`hold:${at.join()}`),
      press({ dataset: { mark } }) {
        if (mark) act(mark);
      },
      take: (mark, at) => openTool()?.take?.(mark?.dataset['id'] ?? null, at) ?? null,
      moved() {
        stopFlight();
        S.frame = null;
      },
      settled: render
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
  void makeGround?.(S.theme).then(ground => {
    made.use(ground);
    render();
  });
  return made;
}

let looked = '';
let shown = '';
/** What the map looks like, so a change can melt into the next instead of jumping. */
const face = (): string => {
  const { map } = S;
  return [map.layer, map.bare, S.model, S.pane === 'glide', Math.floor(S.t / 24)].join();
};
/** After every draw of the page: the look of the land, and a frame when something changed. */
export function syncMap(): void {
  if (!stage) return;
  if (S.theme !== looked) {
    looked = S.theme;
    stage.land?.look(S.theme);
  }
  const now = face();
  if (shown && now !== shown && !S.scrub && !S.play) stage.melt('colours');
  shown = now;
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
