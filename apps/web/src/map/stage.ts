/** The document's map, its input and its synchronization with the app. */
import { Stage, type Ground, type Photo } from '@av/map';
import {
  act,
  actText,
  dayOf,
  define,
  isStill,
  leaveSections,
  onBeat,
  placeText,
  positionIn,
  render,
  S,
  sameView,
  shownLayer
} from '@av/state';
import type { LandTheme } from '@av/tokens';
import { covered, leavesNoMap, onCover, type Cover } from '../parts/pane/index.ts';
import { handOver, setScreen } from './camera.ts';
import { xcKey } from './fields.ts';
import { landNow } from '../paint/look.ts';
import { photoNow } from './photo.ts';
import { paint, publishView } from './scene.ts';
import { mapHour, openTool, pickerCoversTool, tapFor } from './tools.ts';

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
    if (S.nameDraft) {
      act('named');
      return;
    }
    const at = positionIn(text);
    const own = openTool()?.tap;
    if (at && own) own(at);
    else act(`here:${text}`);
  }
});
/** The map keeps its place below a pane that covers it. */
function follow(cover: Cover): void {
  if (stage && !leavesNoMap(cover.below, stage.size.h)) stage.cover(cover);
}
function create(): Stage {
  const made = new Stage(
    S.map,
    {
      tapGuard() {
        const current = sameView();
        // Only the latest forecast opens. Tools need every edit in order.
        return superseded => current() && !S.route.beforeDrag && (!superseded || !!S.nameDraft || !!openTool()?.tap);
      },
      tap: at => act(tapFor(`tap:${placeText(at)}`)),
      longPress: at => act(`here:${placeText(at)}`),
      pressMark({ dataset: { mark } }) {
        if (mark) actText(tapFor(mark));
      },
      startDrag(mark, at) {
        if (pickerCoversTool() || S.full || S.relief) return null;
        const drag = openTool()?.take?.(mark?.dataset['id'] ?? null, at);
        if (!drag) return null;
        // Pointer capture survives a switch away from the flat map.
        const current = sameView();
        return {
          ...drag,
          move(to) {
            if (current()) drag.move(to);
          },
          end() {
            if (current() || !drag.cancel) drag.end?.();
            else drag.cancel();
          }
        };
      },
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
  setScreen(made);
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
export function syncMap(finish: () => void): void {
  if (!stage) return finish();
  const photo = photoNow();
  const land = landNow();
  if (land !== shown?.land || photo !== shown.photo) {
    shown = { land, photo };
    stage.land?.look(land, photo);
  }
  const layer = shownLayer();
  const now = [layer, layer === 'xc' ? xcKey() : '', S.model, dayOf(mapHour())].join();
  if (shownColours && now !== shownColours && !S.scrub && !S.play) stage.crossFade('colours');
  shownColours = now;
  stage.redraw(finish);
}

/** Attach the document's live map when the map host mounts. */
export function mountMap(host: HTMLElement): void {
  stage ??= create();
  host.append(stage.el);
  stage.measure();
  publishView(stage);
  follow(covered());
}
