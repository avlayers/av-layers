let remapSupported: boolean | null = null;

/** Whether this browser can read and write pixels on an `OffscreenCanvas`, which repainting needs. */
export function canRemapTiles(): boolean {
  if (remapSupported !== null) return remapSupported;
  if (typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') {
    remapSupported = false;
    return false;
  }
  try {
    const probe = new OffscreenCanvas(1, 1);
    const ctx = probe.getContext('2d', { willReadFrequently: true });
    remapSupported = Boolean(ctx && typeof ctx.getImageData === 'function' && typeof ctx.putImageData === 'function');
  } catch {
    remapSupported = false;
  }
  return remapSupported;
}
