type Reader = { getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray } };

/**
 * Adds `fillRect` to a fake 2D context for the exactness probe of `@av/client/terrain`: after fills, the next
 * `getImageData` returns the filled pixels, changed by `distort` as fingerprinting protection would.
 */
export function withProbe<T extends Reader>(context: T, distort = (_rgba: Uint8ClampedArray) => {}) {
  const fills = new Map<string, number[]>();
  const read = context.getImageData.bind(context);
  return Object.assign(context, {
    fillStyle: '',
    globalCompositeOperation: 'source-over',
    fillRect(this: { fillStyle: string; globalCompositeOperation: string }, x: number, y: number) {
      // 'copy' clears everything outside the new rectangle.
      if (this.globalCompositeOperation === 'copy') fills.clear();
      fills.set(`${x},${y}`, this.fillStyle.match(/\d+/g)!.map(Number));
    },
    getImageData(x: number, y: number, w: number, h: number) {
      if (!fills.size) return read(x, y, w, h);
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) data.set([...fills.get(`${i % w},${Math.floor(i / w)}`) ?? [0, 0, 0], 255], i * 4);
      fills.clear();
      distort(data);
      return { data };
    }
  });
}
