/**
 * The coloured layer. It is sampled on a grid, on the flat map one larger than the view, and painted once. While time is scrubbed, two hours
 * are blended.
 */
import { valueOf, type Field } from '@av/feed';
import { isCovering, paintGrid, placesOver, sampleGrid, type Places, type Stage, type ValueGrid } from '@av/map';
import type { Box } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { S } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { viewArea, type Area } from '../core/view.ts';
import { heightKey, layerAt, scalesOf } from './fields.ts';
import { toned, type Colour } from './layers.ts';
import { mapMoment } from './tools.ts';

/** Painted pixels for each sample, and the margin of the grid around the view, px. */
const SIZE = 6;
const MARGIN = 110;
/** Steps between two hours. */
const BLENDS = 24;
/** While an hour loads, the colours of another hour of its day stay for this long, ms. */
const OUTDATED_MS = 300;

/** The samples on the map. The hour and the view can be older than the requested ones. */
interface Sampled {
  /** Layer, height and model. */
  readonly kind: string;
  readonly hour: number;
  readonly grid: ValueGrid;
}
/** A picture and the area of the map it covers. Each picture is another object. */
interface Drawn {
  /** The moment that it shows. */
  readonly at: number;
  readonly picture: HTMLCanvasElement;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
interface Canvas {
  /** Where the layer is read. */
  readonly area: Area;
  /** What the picture has to cover, and what it covers when it is new: more, so that a small movement needs no new one. */
  readonly needed: Box;
  readonly sampled: Box;
  redraw(): void;
}
/** The samples of fields at some places, in the units of the colour scale. */
interface Samples {
  readonly places: Places;
  of(id: Colour, field: Field): ValueGrid;
}
function samplesAt(places: Places): Samples {
  const grids = new WeakMap<Field, ValueGrid>();
  const read = (id: Colour, field: Field): ValueGrid =>
    sampleGrid((x, y) => {
      const value = field.at(x, y);
      return value == null ? null : toned(id, value);
    }, places);
  return {
    places,
    of(id, field) {
      const grid = grids.get(field) ?? read(id, field);
      grids.set(field, grid);
      return grid;
    }
  };
}
/** Keeps the samples of every hour, as long as they cover the view, and the last picture. */
export function createColours() {
  const drawings = new Cache<'last', Drawn>(1);
  let picture: HTMLCanvasElement | null = null;
  let samples: Samples | null = null;
  let shown: Sampled | null = null;
  /** Since when the colours are those of another hour, ms. */
  let outdatedSince: number | null = null;

  function samplesOn({ area: { step }, needed, sampled }: Canvas): Samples {
    if (samples?.places.step !== step || !isCovering(samples.places, needed))
      samples = samplesAt(placesOver(sampled, step));
    return samples;
  }
  function isOutdated(shownHour: number, hour: number, redraw: () => void): boolean {
    if (shownHour === hour) {
      outdatedSince = null;
      return false;
    }
    if (dayOf(shownHour) !== dayOf(hour)) return true;
    if (outdatedSince === null) {
      outdatedSince = performance.now();
      setTimeout(redraw, OUTDATED_MS);
    }
    return performance.now() - outdatedSince >= OUTDATED_MS;
  }
  function paint(id: Colour, { hour, grid }: Sampled, next: ValueGrid | null, share: number): Drawn {
    const { up: scale, down: below } = scalesOf(id);
    const make = (): Drawn => {
      const { w, h, pixels } = paintGrid(grid, SIZE, {
        scale,
        ...(below && { below }),
        ...(next && { next: { v: next.v, share } })
      });
      picture ??= document.createElement('canvas');
      if (picture.width !== w || picture.height !== h) Object.assign(picture, { width: w, height: h });
      picture.getContext('2d')!.putImageData(new ImageData(pixels, w, h), 0, 0);
      const pixel = grid.step / SIZE;
      return { at: next ? hour + share : hour, picture, x: grid.x0, y: grid.y0, w: w * pixel, h: h * pixel };
    };
    return drawings.of('last', make, [grid, next, next && share, scale.steps.join()]);
  }
  /** The colours of a layer at the current time; null without values. */
  return (id: Colour, canvas: Canvas): Drawn | null => {
    const t = mapMoment();
    const hour = Math.floor(t);
    const share = Math.round((t - hour) * BLENDS) / BLENDS;
    const kind = [id, S.above, heightKey(), S.model].join('|');
    const reading = layerAt(id, hour, canvas.area);
    const field = valueOf(reading);
    if (field) shown = { kind, hour, grid: samplesOn(canvas).of(id, field) };
    else if (reading.state === 'blank' || shown?.kind !== kind) shown = null;
    if (!shown || isOutdated(shown.hour, hour, canvas.redraw)) {
      shown = null;
      return null;
    }
    const next = field && share ? valueOf(layerAt(id, hour + 1, canvas.area)) : null;
    return paint(id, shown, next && samplesOn(canvas).of(id, next), share);
  };
}
const coloursOfMap = createColours();
let last: Drawn | null = null;
/** @internal */
export const drawnColours = (): Drawn | null => last;
export function drawColours(stage: Stage, id: Colour): void {
  const [needed, sampled] = [stage.bounds(), stage.bounds(MARGIN)];
  last = coloursOfMap(id, { area: viewArea(), needed, sampled, redraw: () => stage.redraw() });
  if (!last) return;
  const { picture, x, y, w, h } = last;
  const { k } = stage.view;
  const c = stage.sheet('colours');
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  c.drawImage(picture, ...stage.at(x, y), w * k, h * k);
}
