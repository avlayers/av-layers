import * as z from 'zod';
import { canonicalCoordE5, compileCoordinateId, compileSpatialCellId } from './roster.js';
import type { RosterCoordinate } from './extract.js';

const columnarSourceSchema = z.object({
  name: z.array(z.string()),
  lat: z.array(z.number().int()),
  lon: z.array(z.number().int()),
  rg: z.array(z.number().int().min(-1)).optional(),
  alt: z.array(z.number().int().nullable()).optional(),
  en: z.array(z.string()).optional()
}).superRefine((val, ctx) => {
  const n = val.name.length;
  if (
    val.lat.length !== n
    || val.lon.length !== n
    || (val.rg && val.rg.length !== n)
    || (val.alt && val.alt.length !== n)
    || (val.en && val.en.length !== n)
  ) {
    ctx.addIssue({ code: 'custom', message: 'Columnar launch table length mismatch' });
  }
});

const sitesIndexSchema = z.object({
  regions: z.array(z.array(z.string())),
  pge: columnarSourceSchema,
  osm: columnarSourceSchema
});

interface LaunchPinRecord {
  readonly source: 'pge' | 'osm';
  readonly sourceLicense: 'paraglidingearth' | 'ODbL-1.0';
  readonly sourceIndex: number;
  readonly name: string;
  readonly coordId: string;
  readonly spatialCellId: string;
  readonly latE5: number;
  readonly lonE5: number;
  readonly altitudeM: number | null;
  readonly regionIndex: number;
}

interface CompiledLaunchCoordinates {
  readonly totalPins: number;
  readonly uniqueCoordinates: readonly (RosterCoordinate & { readonly spatialCellId: string })[];
  readonly bySource: {
    readonly pge: readonly LaunchPinRecord[];
    readonly osm: readonly LaunchPinRecord[];
  };
}

/**
 * Load named launch pins from apps/preview/public/sites/<hash>/index.json, keeping pge and osm
 * in strictly isolated license tables while deduplicating canonical coordinates for extraction.
 */
export function loadLaunchCoordinates(raw: unknown): CompiledLaunchCoordinates {
  const parsed = sitesIndexSchema.parse(raw);
  const coordMap = new Map<string, RosterCoordinate & { readonly spatialCellId: string }>();
  const regionCount = parsed.regions.length;

  const buildTable = (
    source: 'pge' | 'osm',
    sourceLicense: 'paraglidingearth' | 'ODbL-1.0',
    table: z.infer<typeof columnarSourceSchema>
  ): LaunchPinRecord[] => {
    const out: LaunchPinRecord[] = [];
    let accLatE5 = 0;
    let accLonE5 = 0;
    for (let i = 0; i < table.name.length; i++) {
      accLatE5 += table.lat[i]!;
      accLonE5 += table.lon[i]!;
      if (accLatE5 < -9_000_000 || accLatE5 > 9_000_000 || accLonE5 < -18_000_000 || accLonE5 > 18_000_000) {
        throw new RangeError(`Decoded launch coordinate out of bounds at ${source}[${i}]: (${accLatE5}, ${accLonE5})`);
      }
      const regionIndex = table.rg ? table.rg[i]! : -1;
      if (regionIndex >= regionCount) {
        throw new RangeError(`Launch regionIndex out of bounds at ${source}[${i}]: ${regionIndex} >= ${regionCount}`);
      }
      const rawAlt = table.alt ? table.alt[i] : null;
      // index.json encodes unknown altitude as 0 (matching apps/preview/src/features/sites/site-catalog.ts).
      const altitudeM = rawAlt === null || rawAlt === undefined || rawAlt === 0 ? null : rawAlt;
      const { latE5, lonE5 } = canonicalCoordE5(accLatE5 / 1e5, accLonE5 / 1e5);
      const coordId = compileCoordinateId(latE5, lonE5);
      const spatialCellId = compileSpatialCellId(latE5, lonE5);
      const existing = coordMap.get(coordId);
      if (!existing) {
        coordMap.set(coordId, { coordId, latE5, lonE5, spatialCellId });
      } else if (existing.latE5 !== latE5 || existing.lonE5 !== lonE5) {
        throw new Error(`64-bit coordId collision at ${coordId}: (${existing.latE5}, ${existing.lonE5}) vs (${latE5}, ${lonE5})`);
      }
      out.push({
        source,
        sourceLicense,
        sourceIndex: i,
        name: table.name[i]!,
        coordId,
        spatialCellId,
        latE5,
        lonE5,
        altitudeM,
        regionIndex
      });
    }
    return out;
  };

  const pge = buildTable('pge', 'paraglidingearth', parsed.pge);
  const osm = buildTable('osm', 'ODbL-1.0', parsed.osm);
  const uniqueCoordinates = [...coordMap.values()].sort((a, b) =>
    a.spatialCellId < b.spatialCellId ? -1 : a.spatialCellId > b.spatialCellId ? 1 : a.coordId < b.coordId ? -1 : a.coordId > b.coordId ? 1 : 0
  );

  return {
    totalPins: pge.length + osm.length,
    uniqueCoordinates,
    bySource: { pge, osm }
  };
}
