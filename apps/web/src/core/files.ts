/** Files that the browser saves on the device. */

/** Time for the browser to save a file, ms. */
const SAVED_MS = 10_000;
export function saveFile(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), SAVED_MS);
}
