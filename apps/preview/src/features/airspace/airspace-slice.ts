import { AIRSPACE_M_PER_DEGREE } from '@av/contracts/geometry';
import { flightLevelM } from '@av/windgram/airspace';
import {
  ceilingHighM, floorLowM, isSurface, limitMetres, limitText, tileKey,
  type AirspaceLimit, type AreaProps
} from '@av/contracts/airspace';
import { airspaceBetween, inTile, limits, metresPerTileUnit, overIn, tilesAround } from './airspace-query';
import { resetAirspacePresence } from './airspace-tiles';

/** One airspace shelf along a directional cross-section slice. */
export interface SliceShelf {
  readonly id: string;
  readonly kind: AreaProps['k'];
  readonly cls: string;
  readonly equipment?: 'TMZ' | 'RMZ';
  readonly name: string;
  readonly shortName: string;
  readonly limitsText: string;
  readonly fromM: number;
  readonly toM: number;
  readonly floorM: number | null;
  readonly ceilingM: number | null;
  readonly lateralDistM: number;
  readonly terrainMissing?: boolean;
}

interface CompassPolygon {
  readonly id: string;
  readonly kind: AreaProps['k'];
  readonly rings: readonly (readonly [number, number][])[];
}

interface SliceOptions {
  readonly lat: number;
  readonly lon: number;
  readonly azimuthDeg: number;
  readonly radiusM?: number;
  readonly groundM?: ArrayLike<number>;
  readonly levels?: readonly { readonly pressureHpa: number | null; readonly heightM: number | null }[];
}

export interface AirspaceSliceData {
  readonly radiusM: number;
  readonly azimuthDeg: number;
  readonly shelves: readonly SliceShelf[];
  readonly footprints: readonly CompassPolygon[];
  readonly tileFailed: boolean;
}

export const DEFAULT_SLICE_RADIUS_M = 20_000;
export const SLICE_SAMPLE_COUNT = 161;

const SLICE_ORDER: Readonly<Record<AreaProps['k'], number>> = { notice: 0, radio: 1, ctl: 2, danger: 3, nogo: 4 };

const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;

/** Sample coordinates along a directional slice from `-radiusM` to `+radiusM` along `azimuthDeg` (clockwise from N). */
export function sliceSamplePoints(
  lat: number, lon: number, azimuthDeg: number, radiusM = DEFAULT_SLICE_RADIUS_M, count = SLICE_SAMPLE_COUNT
): { lat: number; lon: number; offsetM: number }[] {
  const rad = azimuthDeg * Math.PI / 180, sin = Math.sin(rad), cos = Math.cos(rad);
  const cosLat = Math.max(0.05, Math.cos(lat * Math.PI / 180));
  return Array.from({ length: count }, (_, i) => {
    const offsetM = count > 1 ? -radiusM + (2 * radiusM * i) / (count - 1) : 0;
    return { lat: lat + (offsetM * cos) / AIRSPACE_M_PER_DEGREE, lon: wrapLon(lon + (offsetM * sin) / (AIRSPACE_M_PER_DEGREE * cosLat)), offsetM };
  });
}

/**
 * Directional vertical airspace cross-section (`-radiusM..+radiusM`) + top-down footprints for the mini compass ring.
 * Only contiguous runs merge (holes/corridors are never bridged); any NaN DEM sample under an AGL shelf marks `terrainMissing`.
 */
export async function airspaceSlice(options: SliceOptions): Promise<AirspaceSliceData> {
  resetAirspacePresence();
  const radiusM = options.radiusM ?? DEFAULT_SLICE_RADIUS_M, azimuthDeg = ((options.azimuthDeg % 360) + 360) % 360;
  const samples = sliceSamplePoints(options.lat, options.lon, azimuthDeg, radiusM, SLICE_SAMPLE_COUNT);
  const count = samples.length, cells = samples.map(({ lat, lon }) => inTile(lat, lon));
  const around = await tilesAround(options.lat, options.lon, radiusM);
  const tileParts = new Map(around.map(t => [tileKey(t.x, t.y), t.parts]));
  const tileFailed = around.some(t => !t.parts);
  const partsAt = (i: number) => tileParts.get(tileKey(cells[i]!.x, cells[i]!.y)) ?? null;
  const over = cells.map((cell, i) => overIn(partsAt(i) ?? [], cell.px, cell.py, true));
  const half = count > 1 ? radiusM / (count - 1) : 0;
  const runs = new Map<string, { props: AreaProps; fromM: number; toM: number }[]>();
  const add = (props: AreaProps, fromM: number, toM: number) => {
    const own = runs.get(props.id) ?? [], last = own.at(-1);
    if (last && fromM <= last.toM + 0.01) last.toM = Math.max(last.toM, toM);
    else own.push({ props, fromM, toM });
    runs.set(props.id, own);
  };
  over.forEach((list, i) => {
    const atM = samples[i]!.offsetM;
    for (const props of list) add(props, Math.max(-radiusM, atM - half), Math.min(radiusM, atM + half));
    const a = partsAt(i), b = i + 1 < count ? partsAt(i + 1) : null;
    if (a && b) for (const props of airspaceBetween(cells[i]!, a, [samples[i]!, samples[i + 1]!], list, over[i + 1]!, true)) add(props, atM, samples[i + 1]!.offsetM);
  });

  const groundM = options.groundM, gn = groundM?.length ?? 0, gStep = gn > 1 ? (2 * radiusM) / (gn - 1) : 0;
  const resolve = (limit: AirspaceLimit, ceil: boolean, g: number | null) => {
    if (limit.u === 'UNL' || (!ceil && isSurface(limit))) return { m: null, miss: false };
    if (limit.u === 'FL') return { m: (options.levels?.length ? flightLevelM(options.levels, limit.v) : null) ?? (ceil ? ceilingHighM(limit, 0) : floorLowM(limit)), miss: false };
    if (limit.d === 'GND') return g === null ? { m: null, miss: true } : { m: limitMetres(limit) + g, miss: false };
    return { m: limitMetres(limit), miss: false };
  };
  const shelves: SliceShelf[] = [...runs.values()].flat().map(({ props, fromM, toM }) => {
    const { floor, ceiling } = limits(props);
    let low = Infinity, high = -Infinity, gap = gn === 0;
    for (let i = 0; i < gn; i++) {
      const atM = gn > 1 ? -radiusM + gStep * i : 0;
      if (atM < fromM - gStep) continue;
      if (atM > toM + gStep) break;
      const g = groundM![i]!;
      if (!Number.isFinite(g)) { gap = true; break; }
      low = Math.min(low, g);
      high = Math.max(high, g);
    }
    const fl = resolve(floor, false, !gap && Number.isFinite(low) ? low : null);
    const cl = resolve(ceiling, true, !gap && Number.isFinite(high) ? high : null);
    const equipment: SliceShelf['equipment'] = props.e === 5 ? 'TMZ' : props.e === 6 ? 'RMZ' : undefined;
    return {
      id: props.id, kind: props.k, cls: props.c, ...(equipment ? { equipment } : {}),
      name: props.n || props.s, shortName: props.s || props.n, limitsText: `${limitText(floor)}–${limitText(ceiling)}`,
      fromM, toM, floorM: fl.m, ceilingM: cl.m,
      lateralDistM: fromM <= 0 && toM >= 0 ? 0 : Math.min(Math.abs(fromM), Math.abs(toM)),
      ...(fl.miss || cl.miss ? { terrainMissing: true } : {})
    };
  }).sort((a, b) => SLICE_ORDER[a.kind] - SLICE_ORDER[b.kind] || (a.floorM ?? 0) - (b.floorM ?? 0));

  const kmPerUnit = metresPerTileUnit(options.lat) / 1000, rUnits = (radiusM / 1000) / Math.max(1e-6, kmPerUnit);
  const byId = new Map<string, { kind: AreaProps['k']; rings: [number, number][][] }>();
  for (const { cx, cy, parts } of around) {
    if (!parts) continue;
    for (const { box, props, rings } of parts) {
      if (cx + rUnits < box[0] || cx - rUnits > box[2] || cy + rUnits < box[1] || cy - rUnits > box[3]) continue;
      let entry = byId.get(props.id);
      if (!entry) { entry = { kind: props.k, rings: [] }; byId.set(props.id, entry); }
      for (const ring of rings) {
        const pts: [number, number][] = [];
        let lx = Infinity, ly = Infinity;
        for (const pt of ring) {
          const ex = (pt.x - cx) * kmPerUnit, ny = (cy - pt.y) * kmPerUnit;
          if (!pts.length || (ex - lx) ** 2 + (ny - ly) ** 2 >= 0.12) { pts.push([Math.round(ex * 10) / 10, Math.round(ny * 10) / 10]); lx = ex; ly = ny; }
        }
        if (pts.length >= 3) entry.rings.push(pts);
      }
    }
  }
  const footprints: CompassPolygon[] = [...byId.entries()].map(([id, v]) => ({ id, ...v })).sort((a, b) => SLICE_ORDER[a.kind] - SLICE_ORDER[b.kind]);
  return { radiusM, azimuthDeg, shelves, footprints, tileFailed };
}
