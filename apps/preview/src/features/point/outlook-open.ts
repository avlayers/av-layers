import { normalizePoint, samePoint } from '@av/client';
import type { PreviewContext } from '../../app/context';
import type { PreviewCommands } from '../../app/preview-commands';
import { ARRIVAL_HOUR } from '../timeline/arrival-hour';
import { localTimeFromMs, nearestFrameIndexForDay } from '../timeline/day-scale';

/** A saved place or launch this close to the map centre stands in for it: under one GFS cell. */
const SNAP_M = 15_000;

/**
 * Opens the Windgram on local `day` (a rail outlook chip) at its frame nearest 13:00, without moving the map's hour.
 * An open point expands on that day; otherwise a direct Windgram opens at the saved place, else the launch, within
 * 15 km of the map centre, else at the centre. Each step waits for the one before, so the day survives the open.
 */
export async function openDay(ctx: PreviewContext, commands: PreviewCommands, day: string): Promise<void> {
  const { point, map, sites } = ctx.live, build = ctx.build();
  if (!build || !point || !map) return;
  const timeZone = ctx.forecast().timeZone, frames = build.manifest.frames;
  const indices = frames.flatMap((frame, index) => localTimeFromMs(Date.parse(frame.validTime), timeZone)?.day === day ? [index] : []);
  const id = frames[nearestFrameIndexForDay(frames, indices, timeZone, ARRIVAL_HOUR, 0)]?.id;
  if (!id) return;
  if (point.at()) {
    await point.feature.showFrame(id);
    point.expand();
    return;
  }
  const centre = map.getCenter(), near = normalizePoint(centre.lat, centre.lng);
  const site = sites?.nearestSaved(near, SNAP_M) ?? sites?.nearest(near, SNAP_M);
  const at = site ? normalizePoint(site.lat, site.lon) : near;
  // Focused as soon as the point opens, so the series loads on the day; again once it settles, which `open` reset.
  await commands.openWindgramAt(at, () => void point.feature.showFrame(id));
  // Another point opened, or this one closed, meanwhile.
  if (!samePoint(point.at(), at)) return;
  await point.feature.showFrame(id);
}
