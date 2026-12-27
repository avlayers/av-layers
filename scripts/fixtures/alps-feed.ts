/** The feed of v2 and the client of v1, both with the real API and the Alpine test forecast. */
import { readFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { expect, vi } from 'vitest';
import { startFixtureWorker } from '~tests/scripts-wrangler.js';
import { ApiClient, type PointFrame } from '@av/client';
import { valueOf, type Reading, type Week } from '@av/feed';
import { createLiveFeed, type LiveFeed } from '@av/feed/live';
import { isBare, xy, type Box, type LatLon, type Spot } from '@av/pilot';
import type { Hour } from '@av/sky';
import { heightsOf } from '../../packages/feed/src/live/ground.ts';
import { AIRSPACE_RELEASE, landAnswer } from './alps-land.js';
import { prepareAlpsData, type Changes } from './alps.js';

const FILES = 'http://files.test';
export const ELFER = { lat: 47.0986, lon: 11.3243 };
/** From the Stubai valley to the Karwendel. The test forecast covers 47° to 48° north and 11° to 12° east. */
const middle = xy(47.25, 11.45);
export const VIEW: Box = [middle[0] - 300, middle[1] - 300, middle[0] + 300, middle[1] + 300];
/** The model that the feed selects. */
export const CHOICE = { model: null };

const outside = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const address = url instanceof Request ? url.url : String(url);
  const land = landAnswer(address);
  if (land)
    return new Response(new Uint8Array(land.body), { status: land.status, headers: { 'content-type': land.type } });
  if (!address.startsWith(FILES)) return fetch(url, init);
  const path = new URL(`../../apps/preview/public${address.slice(FILES.length)}`, import.meta.url);
  const file = await readFile(path).catch(() => null);
  return file
    ? new Response(new Uint8Array(file), { headers: { 'content-type': 'application/json' } })
    : new Response(null, { status: 404 });
};

const withoutFiles = async (url: string | URL | Request, init?: RequestInit): Promise<Response> =>
  String(url).includes('/launches/')
    ? Response.json({ code: 'launches-not-ready' }, { status: 404 })
    : outside(url, init);

const PATIENCE = { timeout: 20_000, interval: 40 };
/** Repeats a request until it has an answer, as the screen does. */
export const settled = <T>(ask: () => Reading<T>): Promise<Reading<T>> =>
  vi.waitFor(() => {
    const answer = ask();
    expect(answer.state).not.toBe('loading');
    return answer;
  }, PATIENCE);
export const known = async <T>(ask: () => Reading<T>): Promise<T> => {
  const answer = await settled(ask);
  expect(answer).toMatchObject({ state: 'ready' });
  return valueOf(answer)!;
};
/** Repeats a request until the answer is complete. Hours and launches arrive in parts. */
export const whole = <T>(ask: () => Reading<T>, isComplete: (value: T) => boolean): Promise<T> =>
  vi.waitFor(() => {
    const value = valueOf(ask());
    if (value === null || !isComplete(value)) throw new Error('The answer is not complete');
    return value;
  }, PATIENCE);

/** The run ends 65 hours later: in the afternoon of the day after tomorrow, because the app does not load the hours of the night. */
const START = -2;
export async function openAlps(changes?: Changes) {
  const data = await prepareAlpsData(changes, START);
  const worker = await startFixtureWorker(data.worker, data.persistTo);
  const origin = `http://${worker.address}:${worker.port}`;
  const open = (more: Partial<Parameters<typeof createLiveFeed>[0]> = {}): LiveFeed =>
    createLiveFeed({
      api: origin,
      files: FILES,
      airspace: AIRSPACE_RELEASE,
      readHeights: async blob => heightsOf(PNG.sync.read(Buffer.from(await blob.arrayBuffer())).data),
      fetch: outside as typeof fetch,
      now: () => data.now,
      ...more
    });
  const feed = open();
  /** Read every mark as in a wide view: from the launch file, and for a run without one from the tiles of the map. */
  const wide = {
    files: open({ fewCells: 0 }),
    tiles: open({ fewCells: 0, fetch: withoutFiles as typeof fetch })
  };
  await Promise.all([feed, wide.files, wide.tiles].map(({ zoned }) => zoned));
  const api = new ApiClient({ baseUrl: origin });
  const [entry] = await api.catalog();
  const build = await api.latest(entry!.model);
  /** An hour of the next day, epoch ms. */
  const tomorrow = (hour: number): number => feed.clock(ELFER).ms(24 + hour);
  return {
    feed,
    build,
    tomorrow,
    weekAt: (place: LatLon): Promise<Week> =>
      whole(
        () => feed.week(place, CHOICE),
        week => [9, 13, 15].every(hour => week.at(tomorrow(hour)))
      ),
    launches: (): Promise<readonly Spot[]> =>
      whole(
        () => feed.launches(VIEW),
        list => list.length > 8 && !list.some(isBare)
      ),
    marksOf: async (spots: readonly Spot[], at: number, from: keyof typeof wide): Promise<readonly Hour[]> => {
      const hours = await whole(
        () => wide[from].launchHours(VIEW, at, CHOICE, 0),
        all => spots.every(({ id }) => all.get(id))
      );
      return spots.map(({ id }) => hours.get(id)!);
    },
    /** The frames of a place as v1 loads them. */
    framesAt: async (place: LatLon): Promise<readonly PointFrame[]> => {
      const series = api.pointSeries(build, place, { terrain: false, visibility: true });
      const { frames } = await series.load('forecast', AbortSignal.timeout(20_000), {});
      series.dispose();
      return frames;
    },
    async close(): Promise<void> {
      feed.dispose();
      wide.files.dispose();
      wide.tiles.dispose();
      await worker.stop();
      await data.dispose();
    }
  };
}
export type Alps = Awaited<ReturnType<typeof openAlps>>;
