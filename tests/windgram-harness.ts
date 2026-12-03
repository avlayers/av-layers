// Builders shared by the windgram tests: merged point frames, sounding levels, views, a bound tile callout and fake documents.
// Every function returns fresh objects.
import { vi } from 'vitest';
import type { PinnedBuild, PointFrame } from '@av/client';
import { buildStitchedWindgramView, buildWindgramView, createPointForecast, readWindgram, type SiteForecast } from '../packages/windgram/src/model.ts';
import type { StitchedWindgramOptions } from '../packages/windgram/src/model.ts';
import type { WindgramOptions } from '../packages/windgram/src/scene-types.ts';
import { getWindgramCalloutRenderer } from '../packages/windgram/src/windgram-callout.ts';
import type { WindgramTelemetryStrip } from '../packages/windgram/src/windgram-readout.ts';
import type { UnitSystem } from '../packages/windgram/src/windgram-format.ts';
import { FakeElement } from '../packages/windgram/src/windgram-test-fixture.ts';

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

/** Metric day view of every site hour in the site's zone. */
export function dayView(site: SiteForecast, over: Partial<WindgramOptions> = {}) {
  return buildWindgramView(site, { unitSystem: 'metric', timeZone: site.site.timeZone, hours: site.hours, ...over });
}

/** Metric view of one local day. */
export function dateView(site: SiteForecast, dateKey: string, over: Partial<WindgramOptions> = {}) {
  return dayView(site, { compact: true, heightRange: 'soaring', hours: { timeZone: site.site.timeZone, dateKey }, ...over });
}

export function stitchedView(site: SiteForecast, over: Partial<StitchedWindgramOptions> & Pick<StitchedWindgramOptions, 'dateKeys'>) {
  return buildStitchedWindgramView(site, { unitSystem: 'metric', timeZone: site.site.timeZone, ...over });
}

const quietTelemetry = (over: Partial<WindgramTelemetryStrip> = {}): WindgramTelemetryStrip => ({
  timeChip: '', altChip: '', snappedToTol: false, canSnapToTol: false, calloutBadge: 'ALT', calloutMeteo: '', calloutSoar: '', hasPositiveClimb: false, ...over,
});

interface PaintOptions { tol?: boolean; unit?: UnitSystem; telemetry?: WindgramTelemetryStrip }

/** A tile-2x2 callout bound to fake nodes created on first lookup; `el('tile-hazard')` is `[data-tile-hazard]`. */
export function tile() {
  const nodes = new Map<string, FakeElement>();
  const node = (selector: string) => nodes.get(selector) ?? nodes.set(selector, new FakeElement('g')).get(selector)!;
  const bound = getWindgramCalloutRenderer('tile-2x2').bind({ querySelector: node } as unknown as ParentNode);
  const el = (name: string) => node(`[data-${name}]`);
  const paint = (reading: Reading, aglText: string, mslText: string, { tol = false, unit = 'metric', telemetry = quietTelemetry() }: PaintOptions = {}) =>
    bound.paint({ aglText, mslText, useTol: tol, telemetry, reading, unitSystem: unit });
  const text = (name: string) => el(name).textContent;
  return { el, paint, text, texts: (...names: string[]) => names.map(text), cls: (name: string) => el(name).getAttribute('class') };
}

/** Fake nodes keyed by `[data-<name>]` selectors. */
export function dataNodes(...names: string[]) {
  const map = new Map(names.map(name => [`[data-${name}]`, new FakeElement('g')]));
  const el = (name: string) => map.get(`[data-${name}]`)!;
  return { map, el, text: (name: string) => el(name).textContent, attr: (name: string, attribute: string) => el(name).getAttribute(attribute) };
}

/** A fake document whose elements belong to it, with a `head` and an optional window. */
export function fakeDocument(view: object = new EventTarget()) {
  const head = new FakeElement('head');
  const owner = {
    head,
    getElementById: (id: string) => head.children.find(child => child.id === id) ?? null,
    createElement: (tag: string) => new FakeElement(tag, owner as unknown as Document),
    defaultView: view,
  };
  return owner;
}

/** A chart host whose SVG answers marker selectors; DOMPoint maps through the CTM's `offsetY`, if any. */
export function svgHost(view: { width: number; height: number }, markers: Map<string, FakeElement>, offsetY = () => 0) {
  vi.stubGlobal('DOMPoint', class {
    constructor(readonly x: number, readonly y: number) {}
    matrixTransform(inv: { offsetY?: number }) { return new DOMPoint(this.x, this.y - (inv.offsetY ?? 0)); }
  });
  const svg = { querySelector: (selector: string) => markers.get(selector) ?? null, getScreenCTM: () => ({ inverse: () => ({ offsetY: offsetY() }) }) };
  const host = Object.assign(new FakeElement('div'), {
    ownerDocument: {},
    querySelector: (selector: string) => (selector === 'svg.windgram' ? svg : null),
    getBoundingClientRect: () => ({ left: 0, top: offsetY(), right: view.width, bottom: view.height + offsetY() }),
  });
  const pointer = (type: string, clientX: number, clientY: number, extra: Record<string, unknown> = {}) =>
    host.dispatchEvent(Object.assign(new Event(type), { pointerType: 'mouse', pointerId: 1, clientX, clientY, ...extra }));
  return { host, pointer };
}

/** Screen y of a height in a view. */
export const yAt = (view: { bottom: number; floorM: number; topM: number; plotHeight: number }, heightM: number) =>
  view.bottom - ((heightM - view.floorM) / (view.topM - view.floorM)) * view.plotHeight;
