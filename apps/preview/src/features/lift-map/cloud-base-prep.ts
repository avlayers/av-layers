import { STATUS_MASK, STATUS_VALID } from '@av/contracts/layers';
import { CLOUD_CUMULUS, CLOUD_HILLS, CLOUD_LAND, CLOUD_MAYBE, CLOUD_SPREADS, CLOUD_TIER_MASK, CLOUD_TIER_SHIFT } from '@av/contracts/wind-data';

/**
 * The Cloud base Field's texels as the map draws them (docs/science.md#cloud-base), 8 bytes a texel. `tiers` holds per
 * texel, in 255ths, the drawn (cumulus), drawn-or-maybe, spreads-out and hilltop-under-cloud planes, each the larger of the raw bit
 * and its 3×3 binomial smooth, so a lone cell still draws at its centre while clusters get round edges; hilltops are
 * zeroed off land, and every plane on texels without data. `bases` holds the base in whole metres blended over drawn
 * texels, then over drawn-or-maybe texels, so a blue cell never bends a band.
 */
export interface CloudPlanes {
  readonly width: number;
  readonly height: number;
  readonly tiers: Uint8Array;
  readonly bases: Uint16Array;
}

/** A texel's tier and marks as the map draws them; `base` in metres, NaN on blue. */
export interface CloudSample { tier: number; hills: boolean; base: number }

/** Bytes the prepared planes hold per texel. */
export const CLOUD_PLANE_BYTES = 8;

/**
 * Scratch reused across calls (37 B a texel with a quarter's headroom, about 16 MB at the largest view), so preparing each hour allocates only its
 * result; `releaseCloudScratch` frees it once the Field leaves.
 */
const EMPTY_SCRATCH = { texels: 0, bits: new Uint8Array(0), across: new Uint8Array(0), sums: new Uint8Array(0), base: new Float32Array(0), wAcross: new Float32Array(0), weighted: new Float32Array(0), defined: new Uint8Array(0) };
let scratch = EMPTY_SCRATCH;
export const releaseCloudScratch = (): void => { scratch = EMPTY_SCRATCH; };

/** Builds the planes from a Cloud base mosaic's stored values and flags; value = (stored − `offset`) / `scale` metres. */
export function prepareCloudPlanes(values: Uint16Array, flags: Uint8Array, width: number, height: number, offset: number, scale: number): CloudPlanes {
  const size = width * height;
  if (scratch.texels < size) {
    // A quarter more room, so a view that widens step by step does not reallocate at each step.
    const texels = Math.ceil(size * 1.25);
    scratch = { texels, bits: new Uint8Array(texels * 5), across: new Uint8Array(texels * 5), sums: new Uint8Array(texels * 5), base: new Float32Array(texels), wAcross: new Float32Array(texels * 2), weighted: new Float32Array(texels * 2), defined: new Uint8Array(texels * 2) };
  }
  const { bits, across, sums, base, wAcross, weighted, defined } = scratch;
  bits.fill(0, 0, size * 5); defined.fill(0, 0, size * 2);
  // Bits per texel, interleaved: drawn, drawn-or-maybe, spreads out, hilltop, land.
  for (let i = 0; i < size; i++) {
    const flag = flags[i]!;
    if ((flag & STATUS_MASK) !== STATUS_VALID) { base[i] = 0; continue; }
    const tier = (flag & CLOUD_TIER_MASK) >> CLOUD_TIER_SHIFT, o = i * 5;
    bits[o] = tier >= CLOUD_CUMULUS ? 1 : 0; bits[o + 1] = tier >= CLOUD_MAYBE ? 1 : 0; bits[o + 2] = tier === CLOUD_SPREADS ? 1 : 0;
    bits[o + 3] = flag & CLOUD_HILLS && tier >= CLOUD_MAYBE ? 1 : 0; bits[o + 4] = flag & CLOUD_LAND ? 1 : 0;
    base[i] = (values[i]! - offset) / scale;
  }
  // 3×3 binomial sums (×16) as two 1-2-1 passes, edge texels repeated: of the five bits, then of base × drawn and base ×
  // drawn-or-maybe, whose ratio to the drawn and drawn-or-maybe sums is the blended base.
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x, w = y * width + Math.max(0, x - 1), e = y * width + Math.min(width - 1, x + 1);
    for (let c = 0; c < 5; c++) across[i * 5 + c] = bits[w * 5 + c]! + 2 * bits[i * 5 + c]! + bits[e * 5 + c]!;
    for (let c = 0; c < 2; c++) wAcross[i * 2 + c] = bits[w * 5 + c]! * base[w]! + 2 * bits[i * 5 + c]! * base[i]! + bits[e * 5 + c]! * base[e]!;
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x, n = Math.max(0, y - 1) * width + x, s = Math.min(height - 1, y + 1) * width + x;
    for (let c = 0; c < 5; c++) sums[i * 5 + c] = across[n * 5 + c]! + 2 * across[i * 5 + c]! + across[s * 5 + c]!;
    for (let c = 0; c < 2; c++) weighted[i * 2 + c] = wAcross[n * 2 + c]! + 2 * wAcross[i * 2 + c]! + wAcross[s * 2 + c]!;
  }
  const tiers = new Uint8Array(size * 4), bases = new Uint16Array(size * 2);
  const level = (i: number, c: number) => bits[i * 5 + c] ? 255 : Math.round(255 * sums[i * 5 + c]! / 16);
  for (let i = 0; i < size; i++) {
    if ((flags[i]! & STATUS_MASK) === STATUS_VALID) {
      tiers[i * 4] = level(i, 0); tiers[i * 4 + 1] = level(i, 1); tiers[i * 4 + 2] = level(i, 2);
      tiers[i * 4 + 3] = bits[i * 5 + 4] || sums[i * 5 + 4]! >= 8 ? level(i, 3) : 0;
    }
    for (let k = 0; k < 2; k++) if (sums[i * 5 + k]! > 0) { bases[i * 2 + k] = metres(weighted[i * 2 + k]! / sums[i * 5 + k]!); defined[i * 2 + k] = 1; }
  }
  // One ring outside each blend takes its defined neighbours' mean, so a filtered edge never blends towards 0 m.
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let k = 0; k < 2; k++) {
    const i = y * width + x;
    if (defined[i * 2 + k]) continue;
    let sum = 0, count = 0;
    for (let dy = Math.max(0, y - 1); dy <= Math.min(height - 1, y + 1); dy++) for (let dx = Math.max(0, x - 1); dx <= Math.min(width - 1, x + 1); dx++) {
      const j = dy * width + dx;
      if (defined[j * 2 + k] === 1) { sum += bases[j * 2 + k]!; count++; }
    }
    if (count) bases[i * 2 + k] = metres(sum / count);
  }
  return { width, height, tiers, bases };
}

const metres = (value: number): number => Math.max(0, Math.min(65535, Math.round(value)));

/**
 * The tier, hilltop mark and base at texel coordinate (`x`, `y`) (texel centres at k + 0.5), from the bilinear blend of
 * the four nearest texels: cumulus where the drawn plane reaches ½, spreads out where its plane reaches half of that, else
 * maybe where drawn-or-maybe reaches ½. The map's fragment shader (lift-map-layer.ts) mirrors it; it allocates nothing.
 */
export function sampleCloud(planes: CloudPlanes, x: number, y: number, out: CloudSample): CloudSample {
  const { width, height, tiers, bases } = planes, px = x - 0.5, py = y - 0.5, ix = Math.floor(px), iy = Math.floor(py), fx = px - ix, fy = py - iy;
  let drawn = 0, any = 0, spreads = 0, hills = 0, drawnBase = 0, anyBase = 0;
  for (let corner = 0; corner < 4; corner++) {
    const dx = corner & 1, dy = corner >> 1, w = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
    if (w === 0) continue;
    const i = Math.min(height - 1, Math.max(0, iy + dy)) * width + Math.min(width - 1, Math.max(0, ix + dx));
    drawn += w * tiers[i * 4]! / 255; any += w * tiers[i * 4 + 1]! / 255; spreads += w * tiers[i * 4 + 2]! / 255; hills += w * tiers[i * 4 + 3]! / 255;
    drawnBase += w * bases[i * 2]!; anyBase += w * bases[i * 2 + 1]!;
  }
  const cumulus = drawn >= 0.5;
  out.tier = cumulus ? (spreads >= 0.5 * drawn ? CLOUD_SPREADS : CLOUD_CUMULUS) : any >= 0.5 ? CLOUD_MAYBE : 0;
  out.hills = out.tier > 0 && hills >= 0.5;
  out.base = cumulus ? drawnBase : out.tier ? anyBase : NaN;
  return out;
}

const prepared = new WeakMap<Uint16Array, CloudPlanes>();
/** `prepareCloudPlanes` once per mosaic. */
export function cloudPlanesOf(mosaic: { readonly values: Uint16Array; readonly flags: Uint8Array; readonly width: number; readonly height: number; readonly offset: number; readonly scale: number }): CloudPlanes {
  let planes = prepared.get(mosaic.values);
  if (!planes) prepared.set(mosaic.values, planes = prepareCloudPlanes(mosaic.values, mosaic.flags, mosaic.width, mosaic.height, mosaic.offset, mosaic.scale));
  return planes;
}
