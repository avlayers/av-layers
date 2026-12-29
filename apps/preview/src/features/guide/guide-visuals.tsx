import type { DisplayUnits } from '@av/client';
import { KPH_PER_MPS } from '@av/contracts/units';
import { SKY_LABELS, type Sky } from '@av/windgram/sky';
import { bandSwatches, rgba, starFigure, swatchLand } from '../../layers/bands';
import { scalarLayer } from '../../layers/registry';
import { stopLegendColors, themeLiftLegendColors } from '../../themes/palette';
import { themeOption, type MapTheme } from '../../themes/registry';
import { Glyph } from '../../ui/glyphs';
import { cloudCoverRampColors, spectrumGradientCss, visibilitySwatches } from '../controls/legend-model';
import { WeatherIcon } from '../point/point-weather';
import { WindRose } from '../point/point-widgets';
import { climbGradient, ridgeHatchMarks } from '../ridge/ridge-status';
import { HAZARD_RED, HAZARD_RIM, LAUNCH_GREEN, UNKNOWN_RING } from '../sites/launch-fit';
import { BOLT_FILL, BOLT_RIM, BOLT_SVG, DIAMOND_BOLT, DIAMOND_FACE } from '../sky/bolt-shape';
import { CLOUD_CONTOUR_STROKE, cloudContourOpacity } from '../sky/cloud-contour-style';
import { xcGradient } from '../xc/xc-status';
import type { MapFieldInfo } from './guide-content';

/** Live theme-matched horizontal spectrum bar for each V1 map Field, reusing single-owner legend palettes. */
export function fieldRampCss(field: MapFieldInfo['field'], theme: MapTheme): string {
  if (field === 'lift') {
    const colors = themeLiftLegendColors(theme);
    return spectrumGradientCss(colors.map(color => ({ color, label: '' })));
  }
  if (field === 'ridge') return climbGradient;
  if (field === 'xc-distance') return xcGradient;
  if (field === 'visibility') {
    return spectrumGradientCss(visibilitySwatches(theme).map(color => ({ color, label: '' })));
  }
  if (field === 'cloud-cover-total') {
    return spectrumGradientCss(cloudCoverRampColors(theme).map(color => ({ color, label: '' })));
  }
  const record = scalarLayer(field);
  if (!record) return 'var(--av-surface-track)';
  if (record.bands && record.bandLabels) {
    return spectrumGradientCss(bandSwatches(theme, record).colors.map(color => ({ color, label: '' })));
  }
  if (record.bands) {
    return spectrumGradientCss(record.bands.filter(b => b.alpha > 0).map(b => ({ color: b.color, label: '' })));
  }
  const [low, high] = record.range;
  const values = Array.from({ length: 8 }, (_, i) => low + (high - low) * i / 7);
  return spectrumGradientCss(stopLegendColors(record.stops[theme], values).map(color => ({ color, label: '' })));
}

/** Launch map pin preview mounted on the active theme's land tone so halos, dim Wind-off pins, and dark Hazard markers keep >3:1 contrast. */
export function LaunchMarkerIcon({ id, theme }: { readonly id: string; readonly theme: MapTheme }) {
  const b = themeOption(theme).basemap;
  const land = rgba([...swatchLand(theme), 255]);
  return (
    <span class="gd-land-badge" style={{ '--swatch-bg': land }} aria-hidden="true">
      <svg class="gd-site-svg" viewBox="0 0 20 20">
        {id === 'hazard' ? (
          <>
            <polygon points="10,2.5 17.5,16.5 2.5,16.5" fill="none" stroke="#fff" stroke-width="3.2" stroke-linejoin="round" />
            <polygon points="10,2.5 17.5,16.5 2.5,16.5" fill={HAZARD_RED} stroke={HAZARD_RIM} stroke-width="1.5" stroke-linejoin="round" />
          </>
        ) : id === 'wind-on' ? (
          <circle cx="10" cy="10" r="6" fill={LAUNCH_GREEN} stroke={b.textHalo} stroke-width="2" />
        ) : id === 'check' ? (
          <circle cx="10" cy="10" r="6" fill={b.textHalo} stroke={LAUNCH_GREEN} stroke-width="2.6" />
        ) : id === 'plain' ? (
          <circle cx="10" cy="10" r="6" fill={b.siteMarker} stroke={b.textHalo} stroke-width="2" />
        ) : id === 'wind-off' ? (
          <>
            <circle cx="10" cy="10" r="6" fill={b.textHalo} opacity="0.6" />
            <circle cx="10" cy="10" r="5.2" fill={b.siteMarker} stroke={b.textHalo} stroke-width="1.8" opacity="0.55" />
          </>
        ) : (
          <circle cx="10" cy="10" r="6" fill="none" stroke={UNKNOWN_RING} stroke-width="2.1" stroke-dasharray="3.8 2.2" />
        )}
      </svg>
    </span>
  );
}

/** Live sample of V1's real `WindRose` component aligned on-wind inside its good NE/E launch sectors. */
export function SampleWindRose({ units }: { readonly units: DisplayUnits }) {
  return (
    <div class="gd-rose-wrap" aria-hidden="true">
      <WindRose
        idPrefix="guide"
        values={{
          liftAglM: 1200,
          liftMslM: 1800,
          cloudBase: false,
          climbMps: 2.1,
          noLift: false,
          stars: null,
          windMps: 14 / KPH_PER_MPS,
          windFromDeg: 67,
          gustMps: 22 / KPH_PER_MPS,
          launchGustKmh: 22,
          aloft: { mps: 20 / KPH_PER_MPS, fromDeg: 65 }
        }}
        sectors={0b01_10_10_01}
        hazard={false}
        units={units}
      />
    </div>
  );
}

/** Visual chip for each point-card rating and hazard row, matching `point-widgets.tsx` cues. */
export function PointSymbolVisual({ id }: { readonly id: string }) {
  if (id === 'stars') return <span class="gd-star-sample" aria-hidden="true">{starFigure(4.5)}★</span>;
  if (id === 'storm') return <span class="gd-badge-icon" data-tone="hazard" aria-hidden="true"><Glyph id="storm" width={18} height={18} /></span>;
  if (id === 'rain') return <span class="gd-badge-icon" data-tone="hazard" aria-hidden="true"><Glyph id="rain" width={18} height={18} /></span>;
  if (id === 'gust') return <span class="gd-badge-icon" data-tone="caution" aria-hidden="true"><Glyph id="gust" width={18} height={18} /></span>;
  if (id === 'wind-low') return <span class="gd-badge-icon" data-tone="hazard" aria-hidden="true"><Glyph id="wind-low" width={18} height={18} /></span>;
  if (id === 'wind-aloft') return <span class="gd-badge-icon" data-tone="hazard" aria-hidden="true"><Glyph id="wind-aloft" width={18} height={18} /></span>;
  if (id === 'shear') return <span class="gd-badge-icon" data-tone="caution" aria-hidden="true"><Glyph id="shear" width={18} height={18} /></span>;
  if (id === 'airspace') return <span class="gd-badge-icon" data-tone="hazard" aria-hidden="true"><Glyph id="no-go" width={18} height={18} /></span>;
  if (id === 'visibility') return <span class="gd-badge-icon" data-tone="caution" aria-hidden="true"><Glyph id="visibility" width={18} height={18} /></span>;
  if (id === 'no-storm-data') return <span class="gd-badge-icon" data-tone="hazard" aria-hidden="true"><Glyph id="warn" width={18} height={18} /></span>;
  if (id === 'incomplete') return <span class="gd-badge-icon" data-tone="muted" aria-hidden="true"><b class="gd-incomplete-ring">?</b></span>;
  return <span class="gd-badge-icon" data-tone="muted" aria-hidden="true"><Glyph id="grid-edge" width={18} height={18} /></span>;
}

/** Grid of all 20 V1 weather icons using the real `WeatherIcon` component, keeping icons decorative beside their labels. */
export function SkyIconGrid({ skies }: { readonly skies: readonly Sky[] }) {
  return (
    <div class="gd-sky-grid">
      {skies.map(sky => (
        <div key={sky} class="gd-sky-cell">
          <span aria-hidden="true"><WeatherIcon sky={sky} night={false} size={22} /></span>
          <span>{SKY_LABELS[sky]}</span>
        </div>
      ))}
    </div>
  );
}

/** Visual chip for each V1 map overlay row, reusing single-owner theme cloud veils, contour strokes, and bolt shapes. */
export function OverlayVisual({ id, theme }: { readonly id: string; readonly theme: MapTheme }) {
  const land = rgba([...swatchLand(theme), 255]);
  if (id === 'clouds') {
    const opt = themeOption(theme);
    const c = opt.cloudContours;
    const op = cloudContourOpacity(opt.cloudStyle);
    const veil = spectrumGradientCss(opt.cloudLegend);
    const { broken, overcast } = CLOUD_CONTOUR_STROKE;
    const dash = (d: readonly [number, number], w: number) => d.map(n => (n * w).toFixed(1)).join(' ');
    return (
      <span class="gd-cloud-swatch" style={{ '--swatch-bg': land }} aria-hidden="true">
        <span class="gd-cloud-veil" style={{ '--swatch-bg': veil }} />
        <svg class="gd-overlay-svg" viewBox="0 0 40 16">
          <line x1="2" y1="4" x2="38" y2="4" stroke={c.haloColor} stroke-width={broken.halo} stroke-dasharray={dash(broken.dash, broken.width)} stroke-linecap="round" opacity={op.halo} />
          <line x1="2" y1="4" x2="38" y2="4" stroke={c.brokenColor} stroke-width={broken.width} stroke-dasharray={dash(broken.dash, broken.width)} stroke-linecap="round" />
          <line x1="2" y1="12" x2="38" y2="12" stroke={c.haloColor} stroke-width={overcast.halo} stroke-dasharray={dash(overcast.dash, overcast.width)} stroke-linecap="round" opacity={op.halo} />
          <line x1="2" y1="12" x2="38" y2="12" stroke={c.overcastColor} stroke-width={overcast.width} stroke-dasharray={dash(overcast.dash, overcast.width)} stroke-linecap="round" opacity={op.overcast} />
        </svg>
      </span>
    );
  }
  if (id === 'rain') {
    return (
      <span class="gd-bolt-pair" aria-hidden="true">
        <svg class="gd-bolt-svg" viewBox="0 0 1 1" width="16" height="16" style={{ '--swatch-bg': BOLT_FILL, '--swatch-ink': BOLT_RIM }}><polygon points={BOLT_SVG} /></svg>
        <svg class="gd-diamond-svg" viewBox="0 0 1 1" width="16" height="16">
          <polygon points="0.5,0 1,0.5 0.5,1 0,0.5" fill={BOLT_RIM} />
          <polygon points={DIAMOND_FACE} fill={BOLT_FILL} />
          <polygon points={BOLT_SVG} fill={BOLT_RIM} transform={DIAMOND_BOLT} />
        </svg>
      </span>
    );
  }
  if (id === 'isobars') return <span class="gd-glyph-chip" aria-hidden="true"><Glyph id="isobars" width={20} height={20} /></span>;
  if (id === 'convergence') return <span class="gd-glyph-chip" aria-hidden="true"><Glyph id="convergence-lines" width={20} height={20} /></span>;
  if (id === 'airspace') return <span class="gd-glyph-chip" aria-hidden="true"><Glyph id="airspace" width={20} height={20} /></span>;
  if (id === 'satellite') return <span class="gd-glyph-chip" aria-hidden="true"><Glyph id="satellite" width={20} height={20} /></span>;
  return <span class="gd-glyph-chip" aria-hidden="true"><Glyph id="field" width={20} height={20} /></span>;
}

/** Labelled Airspace line chips matching `layer-key.tsx` so controlled, no-go, and caution zones never rely on colour alone. */
export function AirspaceOverlayChips({ theme }: { readonly theme: MapTheme }) {
  const b = themeOption(theme).basemap;
  return (
    <div class="gd-airspace-chips" role="list" aria-label="Airspace boundary styles">
      {([['Controlled', b.airspaceControl], ['No-go', b.airspaceNoGo], ['Caution', b.airspaceCaution, '4 3']] as const).map(([label, color, dash]) => (
        <span key={label} class="mini-chip" role="listitem">
          <svg class="gd-airspace-line" viewBox="0 0 18 4" width="18" height="4" aria-hidden="true" style={{ '--swatch-bg': color }}>
            <line x1="1.5" y1="2" x2="16.5" y2="2" stroke-width="2" stroke-dasharray={dash} />
          </svg>
          {label}
        </span>
      ))}
    </div>
  );
}

/** Hazard and status hatches shared with the live Stars and Ridge keys (including two-tone Too strong and dotted Unknown). */
export function MapHatchChips({ theme, units }: { readonly theme: MapTheme; readonly units: DisplayUnits }) {
  const starHatch = bandSwatches(theme, scalarLayer('star-rating')!).hatch;
  const ridgeHatches = ridgeHatchMarks(units, true);
  return (
    <div class="gd-hatch-block">
      <p class="mini-scale-label">Map hazard and status hatches</p>
      <div class="gd-hatch-row" role="list" aria-label="Map hazard hatches">
        {starHatch ? <span class="mini-chip" role="listitem"><i style={{ '--swatch-bg': starHatch }} />Stars / XC hazard</span> : null}
        {ridgeHatches.map(mark => (
          <span key={mark.label} class="mini-chip" role="listitem">
            <i style={{ '--swatch-bg': mark.color }} />
            Ridge {mark.label}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Clock and navigation iconography for Symbols tab, pulling Star ribbon tiers and hatch from single-owner `bandSwatches`. */
export function ClockVisual({ id, theme }: { readonly id: string; readonly theme: MapTheme }) {
  if (id === 'ribbon') {
    const { colors, hatch } = bandSwatches(theme);
    const stops = [colors[1], colors[3], colors[4], hatch].filter((bg): bg is string => Boolean(bg));
    return (
      <span class="gd-clock-mini" aria-hidden="true">
        {stops.map((bg, i) => <i key={i} style={{ '--swatch-bg': bg }} />)}
      </span>
    );
  }
  if (id === 'chips') return <span class="gd-chip-sample" aria-hidden="true">Sat ↑</span>;
  return <span class="gd-glyph-chip" aria-hidden="true"><Glyph id="route" width={20} height={20} /></span>;
}
