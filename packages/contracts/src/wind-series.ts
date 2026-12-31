import * as z from './zod.ts';
import { MAX_MANIFEST_JSON_TOKENS } from './json.ts';
import { FIELD_CELL_BYTES, LIFT_OVERVIEW_CELL_BYTES, WIND_CHUNK_LIMIT, WIND_FINE_CELL_BYTES, WIND_INDEX_ENTRIES, WIND_PACK_MAX_BYTES } from './wind-data.ts';

/**
 * The series copy of a build's map data: the published chunks of every kind but native wind, stored again with a tile's
 * forecast hours side by side, so a download that wants many hours of a few tiles reads one range a tile run, not one a
 * frame. A kind's frames group into windows of `seriesWindow(chunkBytes)` in the build's frame order; the last window
 * may be short.
 *
 * Under `series/v1/{model}/{buildId}/`:
 * - `{kind}/{window}/{page}-{part}.bin`: the page's chunks `part × slots … ` in order, each as its bytes for every
 *   frame of the window, frame after frame. `slots` is `seriesPartSlots(chunkBytes)`.
 * - `{kind}/{window}/{page}.idx`: one SHA-256 a chunk of the page, over that chunk's bytes for the whole window.
 * - `index.json` (`windSeriesSchema`), written last: its presence means the copy is whole. It records the window and
 *   part sizes the copy was written with, and readers address by those, not by the constants here.
 */
const SERIES_WINDOWS = [12, 6, 4, 3, 2, 1] as const;
const SERIES_PART_BYTES = 32 * 1024 * 1024;
export const SERIES_INDEX_LIMIT = 1024 * 1024;
export const SERIES_INDEX_JSON_TOKENS = MAX_MANIFEST_JSON_TOKENS;

/**
 * Frames a window of a kind holds: the most, up to twelve, whose bytes for one chunk fit half a frame pack, which is
 * what a download asks for at once (the API holds each response several times over, and every lane asks together).
 */
export const seriesWindow = (chunkBytes: number): number => SERIES_WINDOWS.find(window => window * chunkBytes <= WIND_PACK_MAX_BYTES / 2) ?? 1;
export const seriesPrefix = (model: string, buildId: string): string => `series/v1/${model}/${buildId}`;
/** Chunks one part object holds: whole chunks of a full window within `SERIES_PART_BYTES`, at least one. */
export const seriesPartSlots = (chunkBytes: number): number => Math.min(WIND_INDEX_ENTRIES, Math.max(1, Math.floor(SERIES_PART_BYTES / (seriesWindow(chunkBytes) * chunkBytes))));

/** Only producers and API readers need the full index. Clients validate the public layout below. */
export const windSeriesSchema = /* @__PURE__ */ (() => {
  const digest = z.string().check(z.regex(/^[a-f0-9]{64}$/));
  const object = z.strictObject({ sha256: digest, bytes: z.number().check(z.int(), z.positive(), z.lte(64 * 1024 * 1024)) });
  return z.strictObject({
    version: z.literal(1), model: z.string(), buildId: z.string(),
    /** The published map-data root the copy was built from. */
    mapData: z.strictObject({ sha256: digest, bytes: z.number().check(z.int(), z.positive()) }),
    frames: z.array(z.string().check(z.regex(/^[A-Za-z0-9_-]{1,128}$/))).check(z.minLength(1), z.maxLength(256)),
    kinds: z.array(z.strictObject({
      kind: z.string().check(z.regex(/^(?:fine|(?:overview|lift)-[1-9][0-9]{0,4}|field-[a-z][a-z0-9-]{0,62}[a-z0-9])$/)),
      chunkBytes: z.number().check(z.int(), z.positive(), z.lte(WIND_CHUNK_LIMIT)),
      /** Frames a window: `seriesWindow(chunkBytes)` when written. */
      window: z.number().check(z.int(), z.positive(), z.lte(64)),
      /** Chunks a part object holds, but for a page's last: `seriesPartSlots(chunkBytes)` when written. */
      slots: z.number().check(z.int(), z.positive(), z.lte(WIND_INDEX_ENTRIES)),
      /** Per page: its chunk count, and per window the digest file's SHA-256 and the part objects in order. */
      pages: z.array(z.strictObject({ count: z.number().check(z.int(), z.positive(), z.lte(WIND_INDEX_ENTRIES)),
        windows: z.array(z.strictObject({ indexSha256: digest, parts: z.array(object).check(z.minLength(1), z.maxLength(WIND_INDEX_ENTRIES)) })).check(z.minLength(1), z.maxLength(256)) })).check(z.minLength(1), z.maxLength(256))
    })).check(z.minLength(1), z.maxLength(128))
  });
})();
export type WindSeries = z.infer<typeof windSeriesSchema>;

/** What `GET …/series` tells a download: the frames in copy order, and each kind's chunks and how many frames make its windows. */
export const windSeriesLayoutSchema = z.strictObject({ frames: z.array(z.string()).check(z.minLength(1)),
  kinds: z.array(z.strictObject({ kind: z.string(), chunkBytes: z.number().check(z.int(), z.positive()), window: z.number().check(z.int(), z.positive()), chunks: z.number().check(z.int(), z.positive()) })) });
export type WindSeriesLayout = z.infer<typeof windSeriesLayoutSchema>;

/**
 * Bytes of one cell in a planar chunk of `kind`, which is also its plane count. Native wind and overview chunks
 * stay frame-major: they return 0.
 */
export function seriesPlaneBytes(kind: string): number {
  if (kind === 'fine') return WIND_FINE_CELL_BYTES;
  if (/^lift-[1-9][0-9]{0,4}$/.test(kind)) return LIFT_OVERVIEW_CELL_BYTES;
  if (/^field-[a-z][a-z0-9-]{0,62}[a-z0-9]$/.test(kind)) return FIELD_CELL_BYTES;
  return 0;
}

/**
 * Reorders one chunk window between frame-major `[frame][plane][cells]` and plane-major `[plane][frame][cells]`.
 * `frames` is the window length and `planeBytes` is `seriesPlaneBytes(kind)`. One frame, or a kind with no planes,
 * is already both orders.
 */
function reorderSeriesWindow(bytes: Uint8Array, frames: number, planeBytes: number, toPlane: boolean): Uint8Array {
  if (!Number.isInteger(frames) || frames < 1 || !Number.isInteger(planeBytes) || planeBytes < 0) throw new RangeError('Series window shape is invalid');
  if (planeBytes === 0 || frames < 2) return bytes;
  const chunkBytes = bytes.length / frames;
  if (!Number.isInteger(chunkBytes) || chunkBytes % planeBytes !== 0) throw new RangeError('Series window is not a whole number of planes');
  const cells = chunkBytes / planeBytes, out = new Uint8Array(bytes.length);
  for (let frame = 0; frame < frames; frame++) for (let plane = 0; plane < planeBytes; plane++) {
    const frameAt = frame * chunkBytes + plane * cells, planeAt = plane * frames * cells + frame * cells;
    out.set(bytes.subarray(toPlane ? frameAt : planeAt, (toPlane ? frameAt : planeAt) + cells), toPlane ? planeAt : frameAt);
  }
  return out;
}

export const transposeSeriesWindow = (bytes: Uint8Array, frames: number, planeBytes: number): Uint8Array => reorderSeriesWindow(bytes, frames, planeBytes, true);
export const untransposeSeriesWindow = (bytes: Uint8Array, frames: number, planeBytes: number): Uint8Array => reorderSeriesWindow(bytes, frames, planeBytes, false);
