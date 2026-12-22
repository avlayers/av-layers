// One cached day panel of a stitched windgram: time ticks, fields, marks, and series clipped to the panel.

import { unitsKey } from '@av/client';
import type { SiteForecast } from './internal-meteo.ts';
import type { DisplayUnits } from './windgram-format.ts';
import type { WindgramPresentation } from './windgram-presentation.ts';
import type { WindgramScale } from './windgram-vertical.ts';
import { windgramCadence, visibleWindgramHourIndices, type selectWindgramHours } from './windgram-time-axis.ts';
import { buildWindgramDay } from './windgram-view.ts';

/** Everything a panel depends on; the cache key covers each input that changes its output. */
interface StitchedPanelInput {
  readonly profile: SiteForecast;
  readonly dateKey: string;
  readonly selection: ReturnType<typeof selectWindgramHours>;
  readonly timeZone: string;
  readonly system: DisplayUnits;
  readonly presentation: WindgramPresentation;
  readonly panelLeft: number;
  readonly panelWidth: number;
  readonly scale: WindgramScale;
  readonly labelTime: Intl.DateTimeFormat;
}

type CachedStitchedPanel = ReturnType<typeof buildStitchedPanel>;

const MAX_STITCHED_PANEL_CACHE = 16;
const stitchedPanelCache = new Map<string, CachedStitchedPanel>();

/** Returns the cached panel for unchanged inputs and hours, building it otherwise. */
export function stitchedPanel(input: StitchedPanelInput): CachedStitchedPanel {
  const { profile, dateKey, selection, timeZone, system, panelLeft, panelWidth, scale } = input;
  const { top, bottom, floorM, topM } = scale;
  const panelHours = selection.hours;
  const effCadence = windgramCadence(profile, selection);
  const rawAlign = Date.parse(profile.hours[0]?.validAt ?? '');
  const effAlign = Number.isFinite(rawAlign) ? ((rawAlign % effCadence) + effCadence) % effCadence : -1;
  const panelKey = `${profile.model}|${profile.site.latitude}|${profile.site.longitude}|${timeZone}|${dateKey}|${unitsKey(system)}|${panelLeft}|${panelWidth}|${top}|${bottom}|${floorM}|${topM}|${effCadence}|${effAlign}`;

  const cached = stitchedPanelCache.get(panelKey);
  if (cached && cached.sourceHours.length === panelHours.length && cached.sourceHours.every((h, i) => h === panelHours[i])) return cached;
  const built = buildStitchedPanel(input, effCadence);
  if (!stitchedPanelCache.has(panelKey) && stitchedPanelCache.size >= MAX_STITCHED_PANEL_CACHE) {
    const oldest = stitchedPanelCache.keys().next().value;
    if (oldest !== undefined) stitchedPanelCache.delete(oldest);
  }
  stitchedPanelCache.delete(panelKey);
  stitchedPanelCache.set(panelKey, built);
  return built;
}

function buildStitchedPanel(input: StitchedPanelInput, cadence: number) {
  const { profile, selection, system, presentation, panelLeft, panelWidth, scale, labelTime } = input;
  const panelRight = panelLeft + panelWidth;
  const day = buildWindgramDay(profile, selection, {
    ...presentation, left: panelLeft, right: 0, plotWidth: panelWidth, width: panelRight,
  }, scale, system, labelTime, cadence);
  const { timeAxis: rawTicks, hours: localViewHours, columnWidth: colW } = day;

  const localVisibleTickOffsets = (() => {
    if (rawTicks.length <= 2) return rawTicks.map((_, idx) => idx);
    if (panelWidth < 135) {
      const targets = panelWidth < 82
        ? [panelLeft + panelWidth * 0.28, panelLeft + panelWidth * 0.72]
        : [panelLeft + panelWidth * 0.18, panelLeft + panelWidth * 0.5, panelLeft + panelWidth * 0.82];
      const picked: number[] = [];
      for (const tx of targets) {
        let bestIdx = 0;
        let bestDist = Infinity;
        rawTicks.forEach((t, idx) => {
          const d = Math.abs(t.x - tx);
          if (d < bestDist) { bestDist = d; bestIdx = idx; }
        });
        if (!picked.includes(bestIdx) && (picked.length === 0 || rawTicks[bestIdx]!.x - rawTicks[picked.at(-1)!]!.x >= 21)) {
          picked.push(bestIdx);
        }
      }
      return picked;
    }
    return visibleWindgramHourIndices(
      {
        hours: rawTicks.map((t) => ({ x: Math.max(panelLeft + 10, Math.min(panelRight - 10, t.x)) })),
      },
      38,
    );
  })();

  const firstData = localViewHours[0];
  const lastData = localViewHours.at(-1);
  const covLeft = firstData ? Math.max(panelLeft, Math.min(panelRight, firstData.x - colW / 2)) : panelRight;
  const covRight = lastData ? Math.max(panelLeft, Math.min(panelRight, lastData.x + colW / 2)) : panelLeft;
  const uncoveredSpans =
    firstData && lastData && covRight > covLeft
      ? [
          { x: panelLeft, width: Math.max(0, covLeft - panelLeft) },
          { x: covRight, width: Math.max(0, panelRight - covRight) },
        ].filter((span) => span.width > 0.5)
      : rawTicks.length
        ? [{ x: panelLeft, width: panelWidth }]
        : [];

  return { ...day, localVisibleTickOffsets, uncoveredSpans };
}
