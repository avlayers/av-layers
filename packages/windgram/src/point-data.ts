// Converts loaded point frames into the forecast, day calendar, and status flags the panel renders.

import { renderedFrames } from '@av/contracts/publication';
import {
  assessHour, classifyForecastDays, outlookDayFigure, pointHourStars, type OutlookShiftKit, type PinnedBuild, type PointFrame, type PointHourStars,
  type PointSeries, type PointTerrain, type pointLiftExpectation
} from '@av/client';
import type { createPointForecast } from './from-av-profile.ts';
import type { SiteForecast } from './internal-meteo.ts';
import type { OutlookChange } from './windgram-view.ts';
import { groupFrames, type Calendar } from './point-calendar.ts';
import { findBestSoaringDayKey } from './point-view-mode.ts';
import { hourPilotCeiling } from './windgram-clouds.ts';

export type PointWindgramInput = Pick<PointSeries, 'frames' | 'siteTerrain'>;
/** The previous run's stars at the point, by its frame ids: outlook days that changed get the banner's change. */
export interface PreviousRunStars {
  readonly build: PinnedBuild;
  readonly stars: ReadonlyMap<string, PointHourStars>;
  /** The comparison and its words, loaded with the read: the Windgram never imports them. */
  readonly kit: OutlookShiftKit;
}

interface PointData extends Calendar {
  loaded: ReadonlyMap<string, PointFrame>;
  forecast: SiteForecast;
  siteTerrainKey: string;
  bestDayKey: string | null;
  /** Outlook days (`classifyForecastDays`) with their figure for the banner's name: `about 3 stars`, `hazard` or empty. */
  outlookDays: ReadonlyMap<string, string>;
  /** Outlook days whose stars changed since `previous` (`outlookShifts`). */
  outlookChanges: ReadonlyMap<string, OutlookChange>;
  daylightDayCount: number;
  hasSounding: boolean;
  hasValues: boolean;
  partial: boolean;
}

/** Returns a memoized converter: unchanged frames, totals, and terrain reuse the previous result. */
export function createPointDataSource(
  build: PinnedBuild,
  toForecast: ReturnType<typeof createPointForecast>,
  lift: ReturnType<typeof pointLiftExpectation>,
  countDaylightDays: (cal: Calendar) => number,
) {
  const { layers: liftLayers, frames: liftFrames } = lift;
  const starsPublished = build.manifest.layers.includes('star-rating');
  const mapFrameIds: ReadonlySet<string> = new Set(renderedFrames(build.manifest).map(frame => frame.id));
  let grouped: Calendar | undefined;
  let derivedMemo: {
    frames: readonly PointFrame[];
    totalFrames: number | undefined;
    previous: PreviousRunStars | null | undefined;
    siteTerrain: PointTerrain | null | undefined;
    data: PointData;
  } | null = null;
  return (nextInput: PointWindgramInput, nextOptions: { readonly totalFrames?: number; readonly previous?: PreviousRunStars | null }): PointData => {
    if (
      derivedMemo &&
      derivedMemo.totalFrames === nextOptions.totalFrames &&
      derivedMemo.previous === nextOptions.previous &&
      derivedMemo.siteTerrain === nextInput.siteTerrain &&
      derivedMemo.frames.length === nextInput.frames.length &&
      derivedMemo.frames.every((f, i) => f === nextInput.frames[i])
    ) {
      return derivedMemo.data;
    }
    const loaded = new Map(nextInput.frames.map(frame => [frame.id, frame]));
    const frames = nextOptions.totalFrames === undefined
      ? build.manifest.frames.filter(frame => loaded.has(frame.id))
      : build.manifest.frames.slice(0, nextOptions.totalFrames);
    const forecast = toForecast(frames, loaded, nextInput.siteTerrain);
    const previous = grouped;
    const calendar = previous && previous.frames.length === frames.length && frames.every(({ id, validTime }, i) => {
      const old = previous.frames[i]!;
      return old.id === id && old.validTime === validTime;
    }) ? previous : groupFrames(frames, forecast.site.timeZone);
    grouped = calendar;

    // One day rule with the Clock: map days rank with every hour they hold (a 12Z run's Saturday afternoon tail
    // frames too); outlook days never become the best day. The pick waits for every hour of the map days only.
    const classified = classifyForecastDays(frames, index => mapFrameIds.has(frames[index]!.id), forecast.site.timeZone);
    const mapDays = classified.filter(day => day.kind === 'map'), ranked = mapDays.flatMap(day => [...day.map, ...day.tail].map(index => frames[index]!));
    let bestDayKey: string | null = null;
    if (ranked.every(frame => loaded.has(frame.id))) {
      const assessments = new Map(ranked.map(({ id, validTime }) => [validTime, assessHour(loaded.get(id)!, build)]));
      const forecastMap = new Map(
        forecast.hours.filter(h => assessments.has(h.validAt)).map(h => {
          const assessed = assessments.get(h.validAt)!;
          return [
            h.validAt,
            {
              usableLiftTopM: hourPilotCeiling(h)?.m ?? null,
              terrainM: h.fineTerrainM ?? h.modelTerrainM,
              thermalVelocityMps: h.thermalVelocityMps,
              surfaceWindMps: h.surface.windSpeedMps,
              stars: assessed.stars,
              status: assessed.status,
              hazards: [...assessed.hazards, ...(assessed.cautions ?? []).map(id => ({ id }))],
              missing: assessed.factor === 'hazard-data-missing' ? [...assessed.missing, 'hazard-data-missing'] : assessed.missing,
            },
          ];
        }),
      );
      bestDayKey = findBestSoaringDayKey(mapDays.map(day => day.day), calendar.days, forecastMap, starsPublished);
    }
    const outlookDays = new Map(classified.filter(day => day.kind === 'outlook').map(day => [day.day, outlookDayFigure(
      [...day.map, ...day.tail].map(index => { const frame = loaded.get(frames[index]!.id); return { validMs: Date.parse(frames[index]!.validTime), stars: frame && pointHourStars(frame, build) }; }),
      forecast.site.timeZone,
    )]));
    const prior = nextOptions.previous, cycle = prior && prior.kit.cycleLabel(prior.build, build);
    const outlookChanges = new Map(prior ? [...prior.kit.outlookShifts({ build, stars: new Map([...loaded].map(([id, frame]) => [id, pointHourStars(frame, build)])) }, prior, forecast.site.timeZone)]
      .map(([day, shift]) => [day, { figures: prior.kit.shiftFigures(shift), was: prior.kit.shiftWas(shift, cycle!) }]) : []);
    const siteTerrainKey = nextInput.siteTerrain
      ? `${nextInput.siteTerrain.status}:${nextInput.siteTerrain.elevationM ?? 'null'}`
      : '';

    const result: PointData = {
      ...calendar,
      loaded,
      forecast,
      siteTerrainKey,
      bestDayKey,
      outlookDays,
      outlookChanges,
      daylightDayCount: countDaylightDays(calendar),
      hasSounding: forecast.hours.some(hour => hour.levels.length > 0),
      hasValues: nextInput.frames.some(({ layers }) => Object.keys(layers).some(id => id !== 'visibility' && layers[id]?.status === 'valid')),
      partial: frames.some(({ id }) => {
        const frame = loaded.get(id);
        return !frame?.profile || (liftFrames.has(id) && liftLayers.some(layer => !frame.layers[layer]));
      }),
    };
    derivedMemo = {
      frames: nextInput.frames,
      totalFrames: nextOptions.totalFrames,
      previous: nextOptions.previous,
      siteTerrain: nextInput.siteTerrain,
      data: result,
    };
    return result;
  };
}
