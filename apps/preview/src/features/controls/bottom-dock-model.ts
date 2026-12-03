import { formatZoneTime, type PinnedBuild } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import type { LegendStop } from './legend-model';

export function spectrumGradientCss(stops: readonly LegendStop[]): string {
  if (!stops.length) return 'transparent';
  if (stops.length === 1) return stops[0]!.color;
  const parts = stops.map((stop, index) => {
    const pct = Math.round((index / (stops.length - 1)) * 1000) / 10;
    return `${stop.color} ${pct}%`;
  });
  return `linear-gradient(90deg, ${parts.join(', ')})`;
}

export function legendRangeSummary(stops: readonly LegendStop[]): string {
  const labeled = stops.map(stop => stop.label.trim()).filter(Boolean);
  if (labeled.length >= 2) return `${labeled[0]}–${labeled.at(-1)}`;
  return labeled[0] ?? '';
}

/** The hidden time input's position and the screen-reader stamp for the selected frame on `forecast`'s clock. */
export function timeReadout(forecast: { readonly build: PinnedBuild | null; readonly selectedFrame: string | null; readonly expired: boolean; readonly timeZone: string }): { index: number; count: number; stamp: string } {
  const frames = forecast.build ? renderedFrames(forecast.build.manifest).filter(frame => frame.id) : [];
  const index = frames.findIndex(frame => frame.id === forecast.selectedFrame), selected = frames[index];
  return {
    index: Math.max(0, index),
    count: frames.length,
    stamp: !forecast.build || !selected ? (forecast.expired ? 'Build expired; overlay removed' : 'No frame selected')
      : `Selected · ${formatZoneTime(Date.parse(selected.validTime), forecast.timeZone, 'stamp')}`
  };
}
