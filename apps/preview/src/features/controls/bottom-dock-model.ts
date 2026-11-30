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
