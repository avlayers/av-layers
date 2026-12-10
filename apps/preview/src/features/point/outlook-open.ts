import { normalizePoint, zoneClock, type GeoPoint } from '@av/client';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { renderedFrames } from '@av/contracts/publication';
import type { PreviewContext } from '../../app/context';
import type { PreviewCommands } from '../../app/preview-commands';
import { distanceM } from '../map/mercator';
import { ARRIVAL_HOUR } from '../timeline/arrival-hour';
import { nearestFrameIndexForDay } from '../timeline/day-scale';

/** A place this close to the map centre stands in for it: under one GFS cell. */
const SNAP_M = 15_000;
/** The latest tap: a step that runs after an await acts only for it, so a newer tap always wins. */
let latest = 0;

/**
 * Opens the Windgram on local `day` (an outlook chip, or the rail's afternoon link) at its frame nearest 13:00, past the
 * map's hours where the day has any, without moving the map's hour. The Windgram shows before the hour moves, so the
 * card never shows an outlook hour. An open point expands; otherwise a direct Windgram opens at the place `placeNear`
 * picks.
 */
export async function openDay(ctx: PreviewContext, commands: PreviewCommands, day: string): Promise<void> {
  const mine = ++latest;
  const { point, map } = ctx.live, build = ctx.build();
  if (!build || !point || !map) return;
  const open = point.at(), at = open ?? placeNear(ctx, map.getCenter());
  // Picked in the place's own zone, the one its Windgram draws days in.
  const timeZone = resolveSiteTimeZone(at.lat, at.lon).timeZone, frames = build.manifest.frames, mapCount = renderedFrames(build.manifest).length;
  const indices = frames.flatMap((frame, index) => zoneClock(Date.parse(frame.validTime), timeZone)?.day === day ? [index] : []);
  const outlook = indices.filter(index => index >= mapCount);
  const id = frames[nearestFrameIndexForDay(frames, outlook.length ? outlook : indices, timeZone, ARRIVAL_HOUR, 0)]?.id;
  if (!id) return;
  if (open) {
    point.expand();
    await point.feature.showFrame(id);
    return;
  }
  // Focused as soon as the point opens, so its series loads on the day; a newer tap has already moved it.
  await commands.openWindgramAt(at, () => { if (mine === latest) void point.feature.showFrame(id); });
}

/**
 * Where an outlook tap with no point open shows: the most recent site, else a saved place, else a launch, within
 * `SNAP_M` of the map centre. With none, the centre itself: a point the pilot did not pick, accepted because the
 * Windgram header names where it is.
 */
function placeNear(ctx: PreviewContext, centre: { lat: number; lng: number }): GeoPoint {
  const near = normalizePoint(centre.lat, centre.lng), sites = ctx.live.sites;
  const site = ctx.startup.preferences.recentSites().find(recent => distanceM(near, recent) <= SNAP_M)
    ?? sites?.nearestSaved(near, SNAP_M) ?? sites?.nearest(near, SNAP_M);
  return site ? normalizePoint(site.lat, site.lon) : near;
}
