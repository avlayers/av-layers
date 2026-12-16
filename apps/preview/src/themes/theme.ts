import { LIFT_EDGES } from '@av/contracts/layers';

export const DAYLIGHT = { darkChrome: false, basemap: { airspaceControl: '#2f5fd0', airspaceNoGo: '#c4267d' } } as const;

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
  readonly relief: unknown[];
  readonly baseShadow: string;
  readonly baseHighlight: string;
  readonly baseAccent: string;
  readonly baseExaggeration: number;
  readonly topShadow: string;
  readonly topHighlight: string;
  readonly topAccent: string;
  readonly topExaggeration: number;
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
  /** Airspace edges and labels: controlled and radio zones, and no-go and caution zones (`features/airspace`). */
  readonly airspaceControl: string;
  readonly airspaceNoGo: string;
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
  /** False draws lift tiles in the published server palette, unchanged. */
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
