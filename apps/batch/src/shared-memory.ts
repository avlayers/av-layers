type SharedView = Uint8Array | Uint32Array | Float32Array;

/** Workers read these views without a copy per worker; a view already on shared memory is reused. */
export function toShared<T extends SharedView>(view: T): T {
  if (view.buffer instanceof SharedArrayBuffer) return view;
  const copy = new (view.constructor as new (buffer: SharedArrayBuffer) => T)(new SharedArrayBuffer(view.byteLength));
  copy.set(view as never);
  return copy;
}
