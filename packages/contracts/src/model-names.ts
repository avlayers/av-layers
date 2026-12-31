import { MODEL_OPTIONS } from './model-options.ts';

/** Models by their labels, as words: "GFS", "GFS and RRFS", "GFS, ICON and RRFS". An id without a label stands for itself. */
export function modelNames(ids: readonly string[]): string {
  const names = ids.map(id => MODEL_OPTIONS.find(option => option.modelId === id)?.label ?? id);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '';
}
