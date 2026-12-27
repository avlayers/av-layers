/** Texts on the map that are off at first: the numbers of a layer, and the limits of the airspace. */
export async function loadTexts() {
  const [{ drawNumbers, drawPeaks }, { drawZoneNames }] = await Promise.all([
    import('./numbers.ts'),
    import('./zonenames.ts')
  ]);
  return { drawNumbers, drawPeaks, drawZoneNames };
}
