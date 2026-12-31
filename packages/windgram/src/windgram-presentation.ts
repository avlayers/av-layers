/** Display dimensions and mark sizes; forecast sampling stays in the scene modules. */
export const WINDGRAM_PRESENTATION = {
  maxWidth: 800,
  plotAspectRatio: 592 / 656,
  minimumPlotHeight: 160,
  top: 46,
  bottomMargin: 45,
  margins: { left: 52, right: 8 },
  fonts: { primary: 12 },
  strokes: { lift: 1.5, barbRim: 2.85, cloud: 1.65, freezingMark: 1.2 }, // barbRim and cloud match .wg-barb-rim and .wg-cloud-od
  glyphs: {
    minimumHorizontalSpacing: 40, minimumVerticalSpacing: 28,
    barbStaff: 22, calmRadius: 3,
    cloudScale: { minimum: 0.2, maximum: 0.58, columnDivisor: 60 },
  },
} as const;

export interface WindgramPresentation {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottomMargin: number;
  plotWidth: number;
  plotHeight: number;
  fonts: typeof WINDGRAM_PRESENTATION.fonts;
  strokes: typeof WINDGRAM_PRESENTATION.strokes;
  glyphs: typeof WINDGRAM_PRESENTATION.glyphs;
}

interface WindgramPresentationOptions {
  widthPx?: number;
  heightPx?: number;
  /** Already formatted altitude labels, including units when displayed beside each tick. */
  altitudeLabels?: readonly string[];
}

/** Arial digit metrics keep sizing deterministic in browser and static rendering. */
function altitudeLabelWidth(label: string): number {
  return [...label].reduce((width, character) => width + (
    /[0-9]/.test(character) ? 0.556 :
    /[,. ft]/.test(character) ? 0.278 :
    /[−-]/.test(character) ? 0.333 :
    character === 'm' ? 0.833 : 0.6
  ), 0) * WINDGRAM_PRESENTATION.fonts.primary;
}

/** The widest chart whose natural shape fits `heightPx`: the inverse of the natural height below, at the default margins. */
export function naturalWidthForHeight(heightPx: number): number {
  const style = WINDGRAM_PRESENTATION;
  const plotHeight = Math.max(style.minimumPlotHeight, heightPx - style.top - style.bottomMargin);
  return Math.floor(plotHeight / style.plotAspectRatio) + style.margins.left + style.margins.right;
}

/** Fit the natural chart aspect to the space the host assigns. */
export function resolveWindgramPresentation(options: WindgramPresentationOptions): WindgramPresentation {
  const style = WINDGRAM_PRESENTATION;
  const width = Math.max(1, Math.min(style.maxWidth,
    Number.isFinite(options.widthPx) ? Math.floor(options.widthPx!) : style.maxWidth));
  const margins = style.margins;
  const labelWidth = Math.max(0, ...(options.altitudeLabels ?? []).map(altitudeLabelWidth));
  const right = Math.min(margins.right, width - 1);
  // Include the tick gap, bold major-tick width (+12%), and outer inset so 10,000+ ft labels never clip.
  const left = Math.min(Math.max(margins.left, Math.ceil(labelWidth * 1.12 + 18)), width - right - 1);
  const plotWidth = width - left - right;
  const naturalHeight = Math.max(style.minimumPlotHeight, Math.round(plotWidth * style.plotAspectRatio));
  const availableHeight = options.heightPx === undefined || !Number.isFinite(options.heightPx)
    ? naturalHeight : Math.floor(options.heightPx) - style.top - style.bottomMargin;
  const plotHeight = Math.max(1, Math.min(naturalHeight, availableHeight));
  return {
    width, left, right, plotWidth, plotHeight,
    top: style.top,
    bottomMargin: style.bottomMargin,
    height: style.top + plotHeight + style.bottomMargin,
    fonts: style.fonts,
    strokes: style.strokes,
    glyphs: style.glyphs,
  };
}
