import { AUTO_MODEL_ID, drawableFrames, normalizePoint, zoneClock, type GeoPoint } from '@av/client';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { OUTLOOK_MODEL, type OutlookView, type PreviewContext } from '../../app/context';
import type { PreviewCommands } from '../../app/preview-commands';
import type { Site } from '../sites/site-catalog';
import { online } from '../../platform/network';
import { distanceM } from '../map/mercator';
import { ARRIVAL_HOUR, linkMs } from '../timeline/arrival-hour';
import { nearestFrameIndexForDay } from '../timeline/day-scale';

/** A place this close to the map centre stands in for it: under one GFS cell. */
const SNAP_M = 15_000;
/** Below this zoom, the map centre is a region's, not a place's. */
const PROMPT_ZOOM = 8;
/** The latest tap: a step that runs after an await acts only for it, so a newer tap always wins. */
let latest = 0;
/** An Auto link press in flight: a second press waits it out, so the hour to return to stays the first press's. */
let pressing = false;

function promptPlace(commands: PreviewCommands, day: string): void {
  commands.hint(`Pick a place first, then ${new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' })} ${Number(day.slice(8))}`);
}

/**
 * Opens the Windgram on local `day` (an outlook chip) at its frame nearest 13:00, past the
 * map's hours where the day has any, without moving the map's hour. The Windgram shows before the hour moves, so the
 * card never shows an outlook hour. An open point expands; otherwise a direct Windgram opens at `sampled`, where the Clock
 * read a marked chip's change (so the Windgram shows that change), else at the place `placeNear` picks.
 */
export async function openDay(ctx: PreviewContext, commands: PreviewCommands, day: string, sampled?: GeoPoint): Promise<void> {
  const mine = ++latest;
  const { point, map } = ctx.live, build = ctx.build();
  if (!build || !point || !map) return;
  const open = point.at(), at = open ?? sampled ?? placeNear(ctx, map.getCenter(), map.getZoom());
  if (!at) { promptPlace(commands, day); return; }
  // Picked in the place's own zone, the one its Windgram draws days in.
  const timeZone = resolveSiteTimeZone(at.lat, at.lon).timeZone, frames = build.manifest.frames, mapCount = drawableFrames(build).length;
  const indices = frames.flatMap((frame, index) => zoneClock(Date.parse(frame.validTime), timeZone)?.day === day ? [index] : []);
  const outlook = indices.filter(index => index >= mapCount);
  const id = frames[nearestFrameIndexForDay(frames, outlook.length ? outlook : indices, timeZone, ARRIVAL_HOUR, 0)]?.id;
  if (!id) return;
  if (open) {
    point.expand();
    await point.feature.showFrame(id);
    return;
  }
  // Focused as soon as the point opens, so its series loads on the day; a newer tap has already moved it. Settles once
  // that load has.
  let shown: Promise<void> | undefined;
  await commands.openWindgramAt(at, () => { if (mine === latest) shown = point.feature.showFrame(id); });
  await shown;
}

/**
 * A regional model's link chip: opens `day` in a temporary GFS view. The model switches to GFS with no history entry (the
 * URL keeps the model shown), the Windgram opens on the day as `openDay` does, and the model returns when that Windgram
 * closes or collapses. A failed GFS load, nothing opened (the zoom hint), or a point GFS leaves out ("No GFS outlook
 * here") returns at once, as does the end of the view, to the model and hour it left: a GFS hour picked in the view stays
 * GFS's. Another model pick ends the view where it stands; Back ends it through `cancel`.
 */
export async function openLinkDay(ctx: PreviewContext, commands: PreviewCommands, day: string): Promise<void> {
  const { state, live: { point } } = ctx;
  if (!point || state.outlook) return;
  const map = ctx.live.map;
  if (!map) return;
  const at = point.at() ?? placeNear(ctx, map.getCenter(), map.getZoom());
  if (!at) { promptPlace(commands, day); return; }
  let selecting = true;
  const leave = () => point.shownAs() === 'windgram' ? point.close() : point.collapse();
  const view: OutlookView = {
    from: ctx.intent().model,
    requestedTime: ctx.intent().requestedTime,
    exit(action) {
      if (action === 'exit' || selecting) restore();
    },
    cancel() {
      if (state.outlook !== view) return;
      state.outlook = null;
      if (!selecting) leave();
    }
  };
  const restore = () => {
    if (state.outlook !== view) return;
    state.outlook = null;
    ctx.store.writer.intent({ requestedTime: view.requestedTime });
    if (ctx.intent().model === view.from && ctx.build()) ctx.forecastSession.cancelSwitch();
    else void commands.selectModel(view.from, true);
  };
  state.outlook = view;
  await commands.selectModel(OUTLOOK_MODEL, true);
  if (state.outlook !== view) return;
  if (ctx.build()?.manifest.model !== OUTLOOK_MODEL) { restore(); return; }
  selecting = false;
  await openDay(ctx, commands, day, at);
  if (state.outlook !== view) return;
  if (!point.at() || !ctx.store.view.point.value.expanded) { restore(); return; }
  if (point.feature.outside) { commands.hint('No GFS outlook here'); leave(); }
}

/**
 * Auto's link chip: moves Auto's hour to `day` (`linkMs`), where Auto loads the next model of the area's chain. When Auto
 * loads another model instead (the next one has no usable answer here), the chip stops naming it (`refuseNext`); when
 * Auto stays on the build shown, the map also returns to its hour and `day` opens in the GFS outlook. A pan or scrub
 * meanwhile takes over.
 */
export async function openNextDay(ctx: PreviewContext, commands: PreviewCommands, day: string): Promise<void> {
  const build = ctx.build(), frame = ctx.selectedFrame();
  if (!build || pressing) return;
  const at = linkMs(day, Date.parse(drawableFrames(build).at(-1)!.validTime), ctx.forecast().timeZone);
  const next = ctx.forecastSession.autoNext(at), target = new Date(at).toISOString();
  ctx.history.cancelRestore();
  ctx.store.writer.intent({ requestedTime: target });
  pressing = true;
  let settled: boolean;
  try { settled = await ctx.forecastSession.loadAuto(); } finally { pressing = false; }
  if (!settled || ctx.intent().model !== AUTO_MODEL_ID) return;
  const shown = ctx.build();
  // Offline, a failed read says nothing about the next model's coverage.
  if (next && shown?.manifest.model !== next && online.peek()) ctx.forecastSession.refuseNext(next, build.manifest.buildId);
  if (shown !== build) return;
  if (frame) commands.selectFrameId(frame, 'replace');
  await openLinkDay(ctx, commands, day);
}

/**
 * Where an outlook tap with no point open shows: the nearest saved place or recent site within `SNAP_M` of the map centre
 * (the pilot's own), else a launch there. With none, the centre itself when zoomed in (the Windgram header names where it
 * is); zoomed out, null.
 */
function placeNear(ctx: PreviewContext, centre: { lat: number; lng: number }, zoom: number): GeoPoint | null {
  const near = normalizePoint(centre.lat, centre.lng), sites = ctx.live.sites;
  const away = (site: GeoPoint) => distanceM(near, site);
  const own = [sites?.nearestSaved(near, SNAP_M), ...ctx.startup.preferences.recentSites()]
    .filter((site): site is Site => !!site && away(site) <= SNAP_M).sort((a, b) => away(a) - away(b))[0];
  const site = own ?? (ctx.intent().sitesVisible ? sites?.nearest(near, SNAP_M) : null);
  return site ? normalizePoint(site.lat, site.lon) : zoom < PROMPT_ZOOM ? null : near;
}
