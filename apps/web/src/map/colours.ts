/**
 * The coloured layer. It is sampled on a grid, on the flat map one larger than the view, and painted once. While time is scrubbed, two hours
 * are blended.
 */
import { valueOf } from '@av/feed';
import { isCovering, paintGrid, placesOver, sampleGrid, type Places, type Stage, type ValueGrid } from '@av/map';
import type { Box } from '@av/pilot';
import { Cache } from '@av/air/cache';
import { dayOf, S, viewArea, type Area } from '@av/state';
import type { Scale } from '@av/tokens';
import { heightKey, layerAt, scalesOf, xcHour, xcKey, type LayerField } from './fields.ts';
import { toned, type Colour } from './layers.ts';
import { createStay } from './stay.ts';
import { mapMoment } from './tools.ts';

/** Painted pixels for each sample, and the margin of the grid around the view, px. */
const SIZE = 6;
const MARGIN = 110;
/** Steps between two hours. */
const BLENDS = 24;

/** The samples of a field. */
interface Sampling {
  /** Values of wind at the surface are stored as -1 - value; `parts` are in the units of the scales. */
  readonly grid: ValueGrid;
  /** The values by scale: that of the legend, and at the top of the lift also the one for wind at the surface. Their colours do not mix. */
  readonly parts: readonly Float32Array[];
}
/** The samples on the map. The hour and the view can be older than the requested ones. */
interface Sampled extends Sampling {
  /** Layer, height and model. */
  readonly kind: string;
  readonly hour: number;
}
/** A picture and the area of the map it covers. Each picture is another object. */
interface Drawn {
  /** The moment that it shows, and the samples of its hour. */
  readonly at: number;
  readonly grid: ValueGrid;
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
  readonly isDark?: boolean;
  redraw(): void;
}
/** The samples of fields at some places, in the units of the colour scale. */
interface Samples {
  readonly places: Places;
  /** By field object: a feed makes one for each layer, height, hour and view. */
  readonly samplings: WeakMap<LayerField, Sampling>;
  of(id: Colour, field: LayerField): Sampling;
}
/** The samples at these places. Those of a field that `before` has are kept, so a pan reads only the new places. */
function samplesAt(places: Places, before: Samples | null): Samples {
  const samplings = new WeakMap<LayerField, Sampling>();
  /* the samplings alone, so grids do not chain across pans */
  const kept = before?.samplings;
  const read = (id: Colour, field: LayerField): Sampling => {
    const { isAtSurface } = field;
    /* values of the wind at the surface are stored as -1 - value, so a kept sample keeps its level; a speed is never below 0 */
    const grid = sampleGrid(
      (x, y) => {
        const value = field.at(x, y);
        if (value == null) return value;
        return isAtSurface?.(x, y) ? -1 - toned(id, value) : toned(id, value);
      },
      places,
      kept?.get(field)?.grid
    );
    const parts = isAtSurface
      ? [grid.v.map(v => (v < 0 ? NaN : v)), grid.v.map(v => (v < 0 ? -1 - v : NaN))]
      : [grid.v];
    return { grid, parts };
  };
  return {
    places,
    samplings,
    of(id, field) {
      const sampling = samplings.get(field) ?? read(id, field);
      samplings.set(field, sampling);
      return sampling;
    }
  };
}
type Painted = ReturnType<typeof paintGrid>;
/** Adds the pixels of another part, which are where the first one has none. */
function joined(all: Painted, part: Painted): Painted {
  const [to, from] = [new Uint32Array(all.pixels.buffer), new Uint32Array(part.pixels.buffer)];
  for (let n = 0; n < from.length; n++) to[n]! |= from[n]!;
  return all;
}
/** Keeps the samples of every hour, as long as they cover the view, and the last picture. */
function createColours() {
  const drawings = new Cache<'last', Drawn>(1);
  let picture: HTMLCanvasElement | null = null;
  let samples: Samples | null = null;
  let shown: Sampled | null = null;
  const stay = createStay();

  function samplesOn({ area: { step }, needed, sampled }: Canvas): Samples {
    if (samples?.places.step !== step || !isCovering(samples.places, needed))
      samples = samplesAt(placesOver(sampled, step), samples);
    return samples;
  }
  function isOutdated(shownHour: number, hour: number, redraw: () => void): boolean {
    if (shownHour !== hour) return dayOf(shownHour) !== dayOf(hour) || !stay.mayGoOn(redraw);
    stay.end();
    return false;
  }
  function paint(
    id: Colour,
    { hour, grid, parts }: Sampled,
    next: Sampling | null,
    share: number,
    isDark?: boolean
  ): Drawn {
    const { up, down: below, surface } = scalesOf(id, isDark);
    const scales = surface && parts[1] ? [up, surface] : [up];
    const paintPart = (scale: Scale, n: number): Painted => {
      const then = next?.parts[n];
      return paintGrid({ ...grid, v: parts[n]! }, SIZE, {
        scale,
        ...(below && { below }),
        ...(then && { next: { v: then, share } })
      });
    };
    const make = (): Drawn => {
      const { w, h, pixels } = scales.map(paintPart).reduce(joined);
      picture ??= document.createElement('canvas');
      if (picture.width !== w || picture.height !== h) Object.assign(picture, { width: w, height: h });
      picture.getContext('2d')!.putImageData(new ImageData(pixels, w, h), 0, 0);
      const pixel = grid.step / SIZE;
      return { at: next ? hour + share : hour, grid, picture, x: grid.x0, y: grid.y0, w: w * pixel, h: h * pixel };
    };
    const looks = scales.map(({ steps, colors }) => `${steps}|${colors}`);
    return drawings.of('last', make, [grid, next, next && share, ...looks]);
  }
  /** The colours of a layer at the current time; null without values. */
  return (id: Colour, canvas: Canvas): Drawn | null => {
    const isXc = id === 'xc';
    const t = mapMoment();
    const hour = isXc ? xcHour() : Math.floor(t);
    const share = isXc ? 0 : Math.round((t - hour) * BLENDS) / BLENDS;
    const kind = `${isXc ? `xc|${xcKey()}` : `${id}|${S.above}|${heightKey()}`}|${S.model}`;
    const reading = layerAt(id, hour, canvas.area);
    const field = valueOf(reading);
    if (field) shown = { kind, hour, ...samplesOn(canvas).of(id, field) };
    else if (reading.state === 'blank' || shown?.kind !== kind) shown = null;
    if (!shown || isOutdated(shown.hour, hour, canvas.redraw)) {
      stay.end();
      shown = null;
      return null;
    }
    const next = !isXc && field && share ? valueOf(layerAt(id, hour + 1, canvas.area)) : null;
    return paint(id, shown, next && samplesOn(canvas).of(id, next), share, canvas.isDark);
  };
}
let coloursOfMap = createColours();
let last: Drawn | null = null;
/** The colours drawn last. @internal */
export const drawnColours = (): Drawn | null => last;
/** Forgets the samples and the picture, as a new page would. @internal */
export function forgetColours(): void {
  coloursOfMap = createColours();
  last = null;
}
export function drawColours(stage: Stage, id: Colour): void {
  const needed = stage.bounds();
  const sampled = stage.bounds(MARGIN);
  last = coloursOfMap(id, { area: viewArea(), needed, sampled, redraw: () => stage.redraw() });
  if (!last) return;
  const { picture, x, y, w, h } = last;
  const { k } = stage.view;
  const c = stage.sheet('colours');
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  c.drawImage(picture, ...stage.at(x, y), w * k, h * k);
}
