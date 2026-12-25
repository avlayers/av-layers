/** Puts the map on the page and gives its fingers their meaning. */
import { useEffect, useRef } from 'preact/hooks';
import { Stage, type Ground, type GroundLook } from '@av/map';
import { onBeat } from '../core/beat.ts';
import { act, render } from '../core/run.ts';
import { S } from '../core/state.ts';
import { onCover } from '../parts/pane/index.ts';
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

function create(): Stage {
  const made = new Stage(
    S.map,
    {
      tap(at, mark) {
        const tool = openTool();
        const does = mark?.dataset['mark'];
        if (does?.startsWith('pin:') && tool?.launch) {
          tool.launch(does.slice(4), at);
          render();
        } else if (does) act(does);
        else if (S.naming) act('named');
        else if (tool?.tap) {
          tool.tap(at);
          render();
        } else act(`here:${at[0]},${at[1]}`);
      },
      hold(at) {
        const tool = openTool();
        if (tool?.hold) {
          tool.hold(at);
          render();
        } else act(`here:${at[0]},${at[1]}`);
      },
      take: (mark, at) => openTool()?.take?.(mark?.dataset['id'] ?? mark?.dataset['mark'] ?? null, at) ?? null,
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
  onCover((below, beside) => {
    if (below < made.size.h - 40) made.cover(below, beside);
  });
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
  }, []);
  return <div class="map" data-look={isDarkMap() ? 'dark' : 'light'} ref={ref} />;
}
