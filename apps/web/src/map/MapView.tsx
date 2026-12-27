/** The map on the page, and its input. */
import { useEffect, useRef } from 'preact/hooks';
import { Stage, type Ground, type Photo } from '@av/map';
import type { LandTheme } from '@av/tokens';
import { onBeat, render } from '../core/frames.ts';
import { isStill } from '../core/motion.ts';
import { leaveSections } from '../core/navigation.ts';
import { act, define, positionIn } from '../core/run.ts';
import { isDarkMap, isPicker, landNow, S, shownLayer } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { covered, leavesNoMap, onCover, type Cover } from '../parts/pane/index.ts';
import { handOver, setScreen } from './camera.ts';
import { photoNow } from './photo.ts';
import { paint } from './scene.tsx';
import { mapHour, openTool } from './tools.ts';

type CreateGround = (look: LandTheme) => Promise<Ground>;
let createGround: CreateGround | null = null;
let stage: Stage | null = null;
/** MapLibre for the real land, a canvas for the sample. */
export const setGround = (make: CreateGround): void => {
  createGround = make;
};
export const mapStage = (): Stage | null => stage;

define({
  /** The open tool handles a tap. Without one it opens the forecast there, as a long press does over every pane. */
  tap(text) {
    if (S.naming) {
      act('named');
      return;
    }
    const at = positionIn(text);
    const own = openTool()?.tap;
    if (at && own) own(at);
    else act(`here:${text}`);
  }
});
/** A picker covers the pane that would show what a tap does, so the first tap only closes it. */
const tapped = (command: string): void => act(isPicker(S.pane) ? 'leave' : command);
/** The map keeps its place below a pane that covers it. */
function follow(cover: Cover): void {
  if (stage && !leavesNoMap(cover.below, stage.size.h)) stage.cover(cover);
}
function create(): Stage {
  const made = new Stage(
    S.map,
    {
      tap: at => tapped(`tap:${at.join()}`),
      longPress: at => act(`here:${at.join()}`),
      pressMark({ dataset: { mark } }) {
        if (mark) tapped(mark);
      },
      startDrag: (mark, at) => openTool()?.take?.(mark?.dataset['id'] ?? null, at) ?? null,
      moved() {
        handOver();
        leaveSections();
      },
      settled: render,
      isStill
    },
    paint
  );
  made.el.setAttribute('role', 'region');
  made.el.setAttribute('aria-label', 'Map');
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
  onBeat(place => {
    if (place === 'map') made.redraw();
  });
  void createGround?.(landNow()).then(ground => {
    made.use(ground);
    shown = null;
    render();
  });
  return made;
}

/** The look of the land, which also changes when its pictures do. */
let shown: { readonly land: LandTheme; readonly photo: Photo | null } | null = null;
/** When this changes, the coloured layer cross-fades. */
let shownColours = '';
/** Runs after every render of the page. */
export function syncMap(): void {
  if (!stage) return;
  const photo = photoNow();
  const land = landNow();
  if (land !== shown?.land || photo !== shown.photo) {
    shown = { land, photo };
    stage.land?.look(land, photo);
  }
  const now = [shownLayer(), S.model, dayOf(mapHour())].join();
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
    follow(covered());
  }, []);
  return <div class="map" data-look={isDarkMap() ? 'dark' : 'light'} ref={ref} />;
}
