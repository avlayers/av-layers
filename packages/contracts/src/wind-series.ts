import z from 'zod';
import { WIND_CHUNK_LIMIT, WIND_INDEX_ENTRIES } from './wind-data.ts';

/**
 * The series copy of a build's map data: the published chunks of every kind but native wind, stored again with a tile's
 * forecast hours side by side, so a download that wants many hours of a few tiles reads one range a tile run, not one a
 * frame. Frames group into windows of `SERIES_WINDOW` in the build's frame order; the last window may be short.
 *
 * Under `series/v1/{model}/{buildId}/`:
 * - `{kind}/{window}/{page}-{part}.bin`: the page's chunks `part × slots … ` in order, each as its bytes for every
 *   frame of the window, frame after frame. `slots` is `seriesPartSlots(chunkBytes)`.
 * - `{kind}/{window}/{page}.idx`: one SHA-256 a chunk of the page, over that chunk's bytes for the whole window.
 * - `index.json` (`windSeriesSchema`), written last: its presence means the copy is whole. It records the window and
 *   part sizes the copy was written with, and readers address by those, not by the constants here.
 */
export const SERIES_WINDOW = 12;
const SERIES_PART_BYTES = 32 * 1024 * 1024;
export const SERIES_INDEX_LIMIT = 1024 * 1024;

export const seriesPrefix = (model: string, buildId: string): string => `series/v1/${model}/${buildId}`;
/** Chunks one part object holds: whole chunks of a full window within `SERIES_PART_BYTES`, at least one. */
export const seriesPartSlots = (chunkBytes: number): number => Math.min(WIND_INDEX_ENTRIES, Math.max(1, Math.floor(SERIES_PART_BYTES / (SERIES_WINDOW * chunkBytes))));
/** Frames in `window` of a build with `frames` frames. */
export const seriesWindowFrames = (frames: number, window: number): number => Math.max(0, Math.min(SERIES_WINDOW, frames - window * SERIES_WINDOW));

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const object = z.strictObject({ sha256: digest, bytes: z.number().int().positive().max(64 * 1024 * 1024) });
export const windSeriesSchema = z.strictObject({
  version: z.literal(1), model: z.string(), buildId: z.string(),
  /** The published map-data root the copy was built from. */
  mapData: z.strictObject({ sha256: digest, bytes: z.number().int().positive() }),
  /** Frames a window: `SERIES_WINDOW` when written. */
  window: z.number().int().positive().max(64),
  frames: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)).min(1).max(256),
  kinds: z.array(z.strictObject({
    kind: z.string().regex(/^(?:fine|(?:overview|lift)-[1-9][0-9]{0,4}|field-[a-z][a-z0-9-]{0,62}[a-z0-9])$/),
    chunkBytes: z.number().int().positive().max(WIND_CHUNK_LIMIT),
    /** Chunks a part object holds, but for a page's last: `seriesPartSlots(chunkBytes)` when written. */
    slots: z.number().int().positive().max(WIND_INDEX_ENTRIES),
    /** Per page: its chunk count, and per window the digest file's SHA-256 and the part objects in order. */
    pages: z.array(z.strictObject({ count: z.number().int().positive().max(WIND_INDEX_ENTRIES),
      windows: z.array(z.strictObject({ indexSha256: digest, parts: z.array(object).min(1).max(WIND_INDEX_ENTRIES) })).min(1).max(32) })).min(1).max(256)
  })).min(1).max(128)
});
export type WindSeries = z.infer<typeof windSeriesSchema>;
