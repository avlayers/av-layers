import type { ExpressionSpecification } from 'maplibre-gl';
import { LIFT_EDGES, SKY_COVER_TIERS } from '@av/contracts/layers';

export const DAYLIGHT = { darkChrome: false, basemap: { airspaceControl: '#2f5fd0', airspaceNoGo: '#c4267d', airspaceCaution: '#6d28d9' } } as const;

export const DAYLIGHT_CLOUDS = {
  cloudContours: { brokenColor: 'rgba(51, 65, 85, 0.50)', overcastColor: 'rgba(15, 23, 42, 0.82)', haloColor: 'rgba(255, 255, 255, 0.92)' },
  cloudLegend: [
    { color: 'rgba(244, 247, 252, 0.78)', label: '30%' },
    { color: 'rgba(148, 163, 184, 0.48)', label: `${SKY_COVER_TIERS.broken}%` },
    { color: 'rgba(51, 65, 85, 0.64)', label: `${SKY_COVER_TIERS.overcast}%+` }
  ]
} as const;

export const DAYLIGHT_RAIN = {
  haloCasingColor: 'rgba(15, 23, 42, 0.64)', dryHaloColor: 'rgba(255, 255, 255, 0.98)',
  rimStrokeColor: 'rgba(15, 23, 42, 0.88)', coreStrokeColor: 'rgba(15, 23, 42, 0.96)',
  cuffRgb: [18, 28, 44], cuffMaxAlpha: 96
} as const;

/** Top of the lift palette, the last stop of every lift ramp. */
export const MAX_LIFT_M = LIFT_EDGES[LIFT_EDGES.length - 1] ?? 6700;

type LiftEncodingMode = 'smooth' | 'stepped-contour' | 'classic-raw';
export type CloudStyleId = 'sunlit-veil' | 'nephanalysis' | 'satellite-ir';

export interface RgbaStop {
  readonly at: number;
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

interface MiniScaleStop {
  readonly color: string;
  readonly label: string;
}

export interface IsobarThemeTokens {
  readonly minorColor: string;
  readonly majorColor: string;
  readonly haloColor: string;
  readonly textColor: string;
  readonly highColor: string;
  readonly lowColor: string;
}

/** Rain cell edge strokes and the inner cuff drawn by the rain animation. */
interface RainEdgeTokens {
  readonly haloCasingColor: string;
  readonly dryHaloColor: string;
  readonly rimStrokeColor: string;
  readonly coreStrokeColor: string;
  readonly cuffRgb: readonly [number, number, number];
  readonly cuffMaxAlpha: number;
}

interface CloudContourTokens {
  readonly brokenColor: string;
  readonly overcastColor: string;
  readonly haloColor: string;
}

/** Paint tokens for the DEM relief, hillshade and OpenFreeMap vector layers. */
export interface BasemapTokens {
  readonly ocean: string;
  readonly relief: ExpressionSpecification;
  readonly baseShadow: string;
  readonly baseHighlight: string;
  readonly baseAccent: string;
  readonly baseExaggeration: number;
  readonly topShadow: readonly [z12: string, z15: string];
  readonly topHighlight: readonly [z12: string, z15: string];
  readonly topAccent: string;
  readonly topExaggeration: readonly [z12: number, z15: number];
  readonly roadMajor: string;
  readonly roadMinor: string;
  readonly roadCase: string;
  readonly railway: string;
  readonly waterway: string;
  readonly borderMajor: string;
  readonly borderMinor: string;
  readonly aeroText: string;
  readonly peakText: string;
  readonly waterText: string;
  readonly waterHalo: string;
  readonly placeText: string;
  readonly poiText: string;
  /** Flying-site dots and wing icons; reads over the lift palette. */
  readonly siteMarker: string;
  /** Airspace edges and labels: controlled/radio (`airspaceControl`), hard no-go (`airspaceNoGo`), and conditional/caution (`airspaceCaution`). */
  readonly airspaceControl: string;
  readonly airspaceNoGo: string;
  readonly airspaceCaution: string;
  readonly textHalo: string;
}

/**
 * Everything that makes a map theme look the way it does. Code outside `themes/`
 * reads these fields.
 */
export interface ThemeRecord<Id extends string = string> {
  readonly id: Id;
  readonly label: string;
  readonly swatch: string;
  /** False keeps the published Lift palette. */
  readonly remap: boolean;
  readonly darkChrome: boolean;
  readonly liftMode: LiftEncodingMode;
  readonly liftContourStepM: number;
  readonly cloudStyle: CloudStyleId;
  readonly isobar: IsobarThemeTokens;
  readonly cloudContours: CloudContourTokens;
  readonly rainEdge: RainEdgeTokens;
  /** Opacity of the lift layer and of field layers (Climb) until the pilot sets one for this theme. */
  readonly opacity: { readonly lift: number; readonly field: number };
  readonly liftStops: readonly RgbaStop[];
  readonly cloudLegend: readonly MiniScaleStop[];
  readonly rainLegend: readonly MiniScaleStop[];
  readonly basemap: BasemapTokens;
}

/** The theme tokens the sky channels (clouds, rain, isobars) paint with. */
export type ChannelStyles = Pick<ThemeRecord, 'darkChrome' | 'cloudStyle' | 'cloudContours' | 'rainEdge' | 'isobar'>;
