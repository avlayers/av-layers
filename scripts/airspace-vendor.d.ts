// Types for the tiling libraries `scripts/airspace.ts` uses; neither ships its own.
declare module 'geojson-vt' {
  interface Tile { z: number; x: number; y: number; features: { tags: Record<string, unknown> }[] }
  export default class GeoJSONVT {
    constructor(data: unknown, options: Record<string, number>);
    tiles: Record<string, Tile>;
    getTile(z: number, x: number, y: number): Tile | null;
  }
}
declare module 'vt-pbf' {
  const vtpbf: { fromGeojsonVt(layers: Record<string, unknown>, options: { version: number; extent: number }): Uint8Array };
  export default vtpbf;
}
