// Builders shared by the windgram tests: merged point frames, sounding levels, views, a bound tile callout and a mounted chart host.
// Every function returns fresh objects.
import { vi } from 'vitest';
import type { PinnedBuild, PointFrame } from '@av/client';
import { buildStitchedWindgramView } from '../packages/windgram/src/windgram-stitched.ts';
import { buildWindgramView } from '../packages/windgram/src/windgram-view.ts';
import { createPointForecast } from '../packages/windgram/src/from-av-profile.ts';
import { readWindgram } from '../packages/windgram/src/windgram-inspector.ts';
import { type SiteForecast } from '../packages/windgram/src/internal-meteo.ts';
import type { StitchedWindgramOptions } from '../packages/windgram/src/windgram-stitched.ts';
import type { WindgramOptions } from '../packages/windgram/src/scene-types.ts';
import { tile2x2Renderer } from '../packages/windgram/src/windgram-callout-tile.ts';
import { fixturePointSample, fixtureProfileBuild, fixtureProfileResponse } from './client-point-fixture.ts';
import type { UnitSystem } from '../packages/windgram/src/windgram-format.ts';

type Reading = ReturnType<typeof readWindgram>;
type Layers = PointFrame['layers'];
type Framed = { layers: Layers };

/** Profile frames with the matching sample layers merged in (frames past the sample keep their own layers). */
export function merged<F extends Framed>({ sample, profile }: { sample: { frames: readonly Framed[] }; profile: { frames: readonly F[] } }): F[] {
  return profile.frames.map((frame, i) => {
    const fine = sample.frames[i];
    return fine ? { ...frame, layers: { ...frame.layers, ...fine.layers } } : frame;
  });
}

/** Sets `value` on existing layers in place. */
export function set(frame: Framed, values: Record<string, number | null>): void {
  for (const [key, value] of Object.entries(values)) frame.layers[key as keyof Layers]!.value = value;
}

/** Adds (or replaces) layers as copies of the surface temperature layer with a new value. */
export function add(frame: Framed, values: Record<string, number | null>): void {
  for (const [key, value] of Object.entries(values)) frame.layers[key as keyof Layers] = { ...frame.layers['sfc-temp-c']!, value };
}

/** Marks usable lift as `no-usable-lift` in place (MSL null, AGL 0) with zero thermal velocity. */
export function noLift(frame: Framed): void {
  Object.assign(frame.layers['usable-lift-msl']!, { value: null, status: 'no-usable-lift' });
  Object.assign(frame.layers['usable-lift-agl']!, { value: 0, status: 'no-usable-lift' });
  frame.layers['thermal-velocity']!.value = 0;
}

export function level(
  pressureHpa: number, heightM: number | null, temperatureC: number, dewPointC: number | null, uWindMps: number, vWindMps: number, omegaPaS: number | null = 0,
) {
  return { pressureHpa, heightM, temperatureC, dewPointC, uWindMps, vWindMps, omegaPaS };
}

export function siteTerrain(elevationM: number, over: Record<string, unknown> = {}) {
  return { elevationM, status: 'valid' as const, interpolated: true, surfaceId: 'gfs-fine', surface: 'DSM', verticalDatum: 'EGM2008', ...over };
}

type ForecastOptions = Parameters<typeof createPointForecast>[2];
type Loaded = Parameters<ReturnType<typeof createPointForecast>>[1];
export function forecastOf(build: PinnedBuild, at: { lat: number; lon: number }, frames: readonly { id: string }[], options?: ForecastOptions) {
  return createPointForecast(build, at, options)(build.manifest.frames, new Map(frames.map(frame => [frame.id, frame])) as unknown as Loaded);
}

export const point = { lat: 37.65, lon: -79.8 };

/** A profile build over `hours` with its sample and profile responses at `point`, and that point's forecast and metric view. */
export function fixture(hours: readonly number[], mapFrameCount = hours.length) {
  const build = fixtureProfileBuild({ frameHours: hours, mapFrameCount });
  const url = `https://api.test/point?lat=${point.lat}&lon=${point.lon}&frame=${build.manifest.frames.map(frame => frame.id).join(',')}&layers=`;
  const sample = fixturePointSample(build, url + 'usable-lift-msl,usable-lift-agl');
  const profile = fixtureProfileResponse(build, url + 'thermal-top-msl,pbl-height-agl,thermal-velocity,sfc-temp-c,wind-gust-10m,cloud-cover-total,cloud-cover-low');
  const forecast = (frames: readonly PointFrame[]) => forecastOf(build, point, frames);
  const view = (frames: readonly PointFrame[]) => {
    const site = forecast(frames);
    return buildWindgramView(site, { unitSystem: 'metric', timeZone: site.site.timeZone, hours: site.hours });
  };
  return { build, sample, profile, forecast, view };
}

/** Metric day view of every site hour in the site's zone. */
export function dayView(site: SiteForecast, over: Partial<WindgramOptions> = {}) {
  return buildWindgramView(site, { unitSystem: 'metric', timeZone: site.site.timeZone, hours: site.hours, ...over });
}

/** Metric view of one local day. */
export function dateView(site: SiteForecast, dateKey: string, over: Partial<WindgramOptions> = {}) {
  return dayView(site, { heightRange: 'soaring', hours: { timeZone: site.site.timeZone, dateKey }, ...over });
}

export function stitchedView(site: SiteForecast, over: Partial<StitchedWindgramOptions> & Pick<StitchedWindgramOptions, 'dateKeys'>) {
  return buildStitchedWindgramView(site, { unitSystem: 'metric', timeZone: site.site.timeZone, ...over });
}

interface PaintOptions { tol?: boolean; unit?: UnitSystem; compactTime?: string; maxWidth?: number }

/** The real tile-2x2 callout markup, bound for painting; `el('tile-hazard')` is its `[data-tile-hazard]` node. Needs a DOM environment. */
export function tile() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.innerHTML = tile2x2Renderer.renderSvg();
  const bound = tile2x2Renderer.bind(svg);
  const el = (name: string) => {
    const node = svg.querySelector(`[data-${name}]`);
    if (!node) throw new Error(`The tile has no [data-${name}] node`);
    return node;
  };
  const paint = (reading: Reading, aglText: string, mslText: string, { tol = false, unit = 'metric', compactTime = '', maxWidth }: PaintOptions = {}) =>
    bound.paint({ maxWidth, aglText, mslText, useTol: tol, telemetry: { compactTime }, reading, unitSystem: unit });
  const text = (name: string) => el(name).textContent;
  return { el, paint, text, texts: (...names: string[]) => names.map(text), cls: (name: string) => el(name).getAttribute('class') };
}

/**
 * A detached chart host for `mountWindgram`. The DOM is real; only layout is stubbed: the host's bounds and the
 * SVG's screen transform, both shifted down by `offsetY()` CSS pixels as if the page had scrolled.
 */
export function svgHost(view: { width: number; height: number }, offsetY = () => 0) {
  const host = document.createElement('div');
  vi.spyOn(host, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, offsetY(), view.width, view.height));
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockImplementation(() => new DOMMatrix([1, 0, 0, 1, 0, offsetY()]));
  const pointer = (type: string, clientX: number, clientY: number, extra: PointerEventInit = {}) =>
    host.dispatchEvent(new PointerEvent(type, { pointerType: 'mouse', pointerId: 1, isPrimary: true, clientX, clientY, ...extra }));
  const node = (name: string) => {
    const found = host.querySelector(`[data-${name}]`);
    if (!found) throw new Error(`The chart has no [data-${name}] node`);
    return found;
  };
  return { host, pointer, text: (name: string) => node(name).textContent, attr: (name: string, attribute: string) => node(name).getAttribute(attribute) };
}
