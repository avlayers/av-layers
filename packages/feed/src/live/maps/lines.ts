/** Lines over the map: equal pressure, and where winds meet. */
import type { FieldMosaic } from '@av/client';
import { gridSpacingM, type Grid } from '@av/contracts/geometry';
import { CONVERGENCE_LINE_MAX_SPACING_M, CONVERGENCE_SWATCH_TOP, convergenceTopMps } from '@av/contracts/layers';
import { distance, latLon, xy, type Box, type Pos } from '@av/pilot';
import type { Choice, LineId, Lines } from '../../feed.ts';
import { blank, unserved, type Reading } from '../../reading.ts';
import { crests, isolines, smoothed, type Dot, type Lattice } from '../trace.ts';
import type { Door, Look } from './door.ts';
import { fieldValue, geometryOf, nativeGrid } from './tiles.ts';

/** Pressure is asked for at this many points each way; a smooth field needs no more. */
const POINTS = 8;
/** Lines this many times finer than the points, one for every second hectopascal. */
const FINER = 4;
const STEP_HPA = 2;
const PRESSURE = 'mslp-hpa';
const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;

/** Pressure at even points of a box, NaN where it is not known. */
async function pressures(door: Door, { shot }: Look, at: (dot: Dot) => Pos, signal: AbortSignal): Promise<Lattice> {
  const points = Array.from({ length: POINTS * POINTS }, (_, n) => {
    const { lat, lon } = latLon(at([n % POINTS, Math.floor(n / POINTS)]));
    return { lat: round4(lat), lon: round4(((lon + 540) % 360) - 180) };
  });
  const answer = await door.api.samples(shot.run.build, { points, frames: [shot.frame], layers: [PRESSURE], signal });
  const v = answer.points.map(({ sample }) => {
    const cell = sample.frames[0]?.layers[PRESSURE];
    return cell?.status === 'valid' ? (cell.value ?? NaN) : NaN;
  });
  return { cols: POINTS, rows: POINTS, v };
}
function isobars(lattice: Lattice, at: (dot: Dot) => Pos): Lines['lines'] {
  const known = Array.from(lattice.v).filter(Number.isFinite);
  const fine = smoothed(lattice, FINER);
  const lines: Lines['lines'][number][] = [];
  const highest = Math.max(...known);
  for (let value = Math.ceil(Math.min(...known) / STEP_HPA) * STEP_HPA; value <= highest; value += STEP_HPA)
    for (const line of isolines(fine, value))
      if (line.length > 3) lines.push({ value, points: line.map(([i, j]) => at([i / FINER, j / FINER])) });
  return lines;
}

const MEETING = 'bl-convergence';
/** Shortest line that is worth drawing, end to end, m. */
const SHORTEST_M = 6000;
/** Crests of rising air that meets, in world positions. */
function meetings(mosaic: FieldMosaic, grid: Grid): Lines['lines'] {
  const { stride, originX, originY, width: cols, height: rows } = mosaic;
  const geometry = geometryOf(grid);
  /* half of what the colours of this layer end at */
  const least = (0.49 * convergenceTopMps(gridSpacingM(grid))) / CONVERGENCE_SWATCH_TOP;
  const v = Float64Array.from({ length: cols * rows }, (_, i) => fieldValue(mosaic, i) ?? 0);
  const place = ([i, j]: Dot): Pos[] => {
    const centre = (stride - 1) / 2;
    const point = geometry.gridToGeographic((originX + i) * stride + centre, (originY + j) * stride + centre);
    return point ? [xy(point.lat, point.lon)] : [];
  };
  return crests({ cols, rows, v }, least)
    .map(line => ({ value: null, points: line.flatMap(place) }))
    .filter(({ points }) => points.length > 1 && distance(points[0]!, points.at(-1)!) >= SHORTEST_M);
}

const ASKED = { kind: 'lines', most: 12 };
function pressureLines(door: Door, look: Look, again: () => unknown): Reading<Lines> {
  const { shot, view } = look;
  if (!shot.run.build.manifest.layers.includes(PRESSURE)) return unserved('layer');
  const [x0, y0, x1, y1] = view.box;
  const at = ([i, j]: Dot): Pos => [x0 + ((x1 - x0) * i) / (POINTS - 1), y0 + ((y1 - y0) * j) / (POINTS - 1)];
  return door.ask<Lines>({
    ...ASKED,
    about: `${shot.name}|pressure`,
    view,
    load: async signal => ({ lines: isobars(await pressures(door, look, at, signal), at) }),
    again
  });
}
function meetingLines(door: Door, look: Look, again: () => unknown): Reading<Lines> {
  const { shot, view } = look;
  const { build } = shot.run;
  const grid = nativeGrid(build);
  /* a coarse model smears them out */
  const sharp = grid !== undefined && gridSpacingM(grid) <= CONVERGENCE_LINE_MAX_SPACING_M;
  if (!sharp || !build.manifest.layers.includes(MEETING)) return unserved('meeting');
  return door.ask<Lines>({
    ...ASKED,
    about: `${shot.name}|meeting`,
    view,
    load: async signal => {
      const mosaic = await door.layer(MEETING, look, signal);
      if (!mosaic) return blank('failed');
      try {
        return { lines: meetings(mosaic, grid) };
      } finally {
        mosaic.release();
      }
    },
    again
  });
}
const LINES: Readonly<Record<LineId, typeof pressureLines>> = { pressure: pressureLines, meeting: meetingLines };
export function linesAt(door: Door, id: LineId, ms: number, box: Box, choice: Choice): Reading<Lines> {
  const seen = door.look(box, ms, choice);
  if (seen.state !== 'ready') return seen;
  return LINES[id](door, seen.value, () => linesAt(door, id, ms, box, choice));
}
