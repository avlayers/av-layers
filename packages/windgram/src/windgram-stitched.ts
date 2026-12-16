// Multi-day Stitched Daylight Windgram scene builder.
// Crops each day of the window to its solar daylight interval, shares a single
// vertical altitude scale across all panels, and computes climb domes, inversions,
// wave ascent, isotherms, cloud decks, wind barbs, and lift curves per day panel.

import type { HourSampling, PublishedForecastHour as ProfileHour, SiteForecast } from './internal-meteo.ts';
import { formatShortDayLabel } from './point-view-mode.ts';
import type { WindgramOptions } from './scene-types.ts';
import type { HourCloudAnalysis, SkyCoverSpan } from './windgram-clouds.ts';
import { visiblePanelHourIndices } from './windgram-panels.ts';
import { stitchedPanel } from './windgram-stitched-panel.ts';
import { selectWindgramHours, type WindgramTimeTick } from './windgram-time-axis.ts';
import {
  windgramFrame,
  windgramSeriesDefinitions,
  type OutlookChange,
  type WindgramDayPanel,
  type WindgramHour,
  type WindgramView,
} from './windgram-view.ts';

export interface StitchedWindgramOptions extends WindgramOptions {
  readonly dateKeys: readonly string[];
  readonly selectedDateKey?: string | null;
  readonly bestDateKey?: string | null;
  /** Outlook days and their figure (`PointData.outlookDays`). */
  readonly outlookDays?: ReadonlyMap<string, string>;
  /** Outlook days that changed since the previous run (`PointData.outlookChanges`). */
  readonly outlookChanges?: ReadonlyMap<string, OutlookChange>;
}

export function buildStitchedWindgramView(
  profile: SiteForecast,
  options: StitchedWindgramOptions,
): WindgramView {
  const timeZone = options.timeZone;
  const dateKeys = options.dateKeys.slice(0, 4);

  const slices = dateKeys.map((dateKey) => {
    const daySelection = selectWindgramHours(profile, {
      timeZone,
      hours: { timeZone, dateKey },
    });
    const effective = daySelection.hours.length === 0 && daySelection.daySource && daySelection.daySource.length > 0 && !daySelection.daylight
      ? { ...daySelection, hours: daySelection.daySource }
      : daySelection;
    return { dateKey, selection: effective };
  });

  const sourceHours: ProfileHour[] = slices.flatMap(s => s.selection.hours);
  const { frame, labelTime } = windgramFrame(profile, options, sourceHours, sourceHours.length ? sourceHours : profile.hours);
  const { left, plotWidth, presentation } = frame;

  const panelCount = Math.max(1, slices.length);
  const seamWidth = panelCount > 1 ? (plotWidth < 380 ? 6 : 8) : 0;
  const totalSeamsWidth = (panelCount - 1) * seamWidth;
  const panelWidth = Math.max(24, (plotWidth - totalSeamsWidth) / panelCount);

  const viewHours: WindgramHour[] = [];
  const sampling: HourSampling[] = [];
  const cloudAnalyses: HourCloudAnalysis[] = [];
  const timeAxis: WindgramTimeTick[] = [];
  const dayPanels: WindgramDayPanel[] = [];
  const fieldsByClass = new Map<string, string>();
  const cloudDeckByClass = new Map<string, string>();
  const append = (target: Map<string, string>, fields: WindgramView['fields']) => {
    for (const { className, path } of fields) {
      if (path) target.set(className, (target.get(className) ?? '') + path);
    }
  };
  const asFields = (paths: Map<string, string>) => Array.from(paths, ([className, path]) => ({ className, path }));
  const skyCoverSpans: SkyCoverSpan[] = [];

  const seriesDefs = windgramSeriesDefinitions();
  const seriesPaths = new Map<string, string[]>();

  const barbs: WindgramView['barbs'] = [];
  const clouds: WindgramView['clouds'] = [];
  const freezing: WindgramView['freezing'] = [];
  const contours: WindgramView['contours'] = [];

  let sumColumnWidths = 0;
  let columnWidthCount = 0;

  slices.forEach((slice, panelIdx) => {
    const panelLeft = left + panelIdx * (panelWidth + seamWidth);
    const panelRight = panelLeft + panelWidth;
    const panelHours = slice.selection.hours;
    const built = stitchedPanel({
      profile,
      dateKey: slice.dateKey,
      selection: slice.selection,
      timeZone,
      system: frame.unitSystem,
      presentation,
      panelLeft,
      panelWidth,
      scale: frame,
      labelTime,
    });

    if (Number.isFinite(built.columnWidth) && built.columnWidth > 0) {
      sumColumnWidths += built.columnWidth;
      columnWidthCount += 1;
    }

    const startHourIndex = viewHours.length;
    for (const s of built.sampling) sampling.push(s);
    cloudAnalyses.push(...built.cloudAnalyses);
    for (const vh of built.hours) viewHours.push(vh);
    const endHourIndex = viewHours.length - 1;

    const firstAxisIdx = timeAxis.length;
    for (const t of built.timeAxis) {
      timeAxis.push({
        validAt: t.validAt,
        label: t.label,
        x: t.x,
        hourIndex: t.hourIndex === null ? null : startHourIndex + t.hourIndex,
      });
    }

    dayPanels.push({
      dateKey: slice.dateKey,
      label: formatShortDayLabel(slice.dateKey),
      isBestDay: options.bestDateKey === slice.dateKey,
      outlook: options.outlookDays?.get(slice.dateKey) ?? null,
      change: options.outlookChanges?.get(slice.dateKey) ?? null,
      isSelectedDay: options.selectedDateKey === slice.dateKey,
      left: panelLeft,
      width: panelWidth,
      columnWidth: built.columnWidth,
      startHourIndex,
      endHourIndex: panelHours.length ? endHourIndex : -1,
      visibleAxisIndices: built.localVisibleTickOffsets.map((offset) => firstAxisIdx + offset),
      seamX: panelIdx < panelCount - 1 ? panelRight + seamWidth / 2 : null,
      seamWidth: panelIdx < panelCount - 1 ? seamWidth : 0,
      uncoveredSpans: built.uncoveredSpans,
    });

    if (!panelHours.length) return;

    append(fieldsByClass, built.fields);
    append(cloudDeckByClass, built.cloudDeckFields);
    skyCoverSpans.push(...built.skyCoverSpans);
    contours.push(...built.contours);
    for (const b of built.barbs) barbs.push(startHourIndex === 0 ? b : { ...b, hourIndex: startHourIndex + b.hourIndex });
    for (const f of built.freezing) freezing.push(startHourIndex === 0 ? f : { ...f, hourIndex: startHourIndex + f.hourIndex });
    for (const c of built.clouds) clouds.push(startHourIndex === 0 ? c : { ...c, hourIndex: startHourIndex + c.hourIndex });
    for (const { key, path: subPath } of built.series) {
      if (!subPath) continue;
      const list = seriesPaths.get(key);
      if (list) list.push(subPath);
      else seriesPaths.set(key, [subPath]);
    }
  });

  // Layer inversions -> subsidence -> wave lift -> thermal climb domes -> missing masks cleanly.
  const rank = (cls: string) =>
    cls.startsWith('wg-inversion-') ? 0
      : cls.startsWith('wg-subsidence-') ? 1
      : cls.startsWith('wg-wave-') ? 2
      : cls.startsWith('wg-climb-') ? 3 : 4;
  const finalFields = asFields(fieldsByClass).sort((a, b) => rank(a.className) - rank(b.className));

  const avgColumnWidth = columnWidthCount > 0 ? sumColumnWidths / columnWidthCount : plotWidth / Math.max(1, viewHours.length);
  const visibleHours = visiblePanelHourIndices(dayPanels, viewHours);
  const selectedHourIndex = visibleHours.reduce(
    (best, index) =>
      (viewHours[index]!.thermalVelocityMps ?? -1) > (viewHours[best]!.thermalVelocityMps ?? -1) ? index : best,
    visibleHours[0] ?? 0,
  );

  return {
    ...frame,
    columnWidth: avgColumnWidth,
    sourceHours,
    sampling,
    cloudAnalyses,
    timeAxis,
    hours: viewHours,
    dayPanels,
    fields: finalFields,
    cloudDeckFields: asFields(cloudDeckByClass),
    skyCoverSpans,
    contours,
    barbs,
    clouds,
    freezing,
    series: seriesDefs.map(([key, label, color, dash]) => ({
      key,
      label,
      color,
      dash,
      path: (seriesPaths.get(key) ?? []).join(' '),
    })),
    selectedHourIndex,
  };
}
