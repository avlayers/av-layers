import { baseUnitSystem, formatAltitude, type DisplayUnits } from '@av/client';
import { METRES_PER_FOOT } from '@av/contracts/units';
import { sampleStops } from '../../themes/palette';

// A square-root scale gives the first 150 m nearly a third of the key.
const topM = 1500;
export const lowM = 50;
const position = (m: number) => Math.sqrt(Math.min(topM, m) / topM);
export const arrivalPosition = (m: number) => position(m) * 100 + '%';
const stop = (m: number, r: number, g: number, b: number, a = 178) => ({ at: position(m), r, g, b, a });
const stops = [
  stop(0, 187, 18, 46, 224),
  stop(15, 243, 56, 39, 215),
  stop(lowM, 255, 158, 25, 197),
  stop(100, 255, 222, 65, 186),
  stop(160, 176, 223, 80),
  stop(240, 67, 204, 118),
  stop(360, 0, 182, 145),
  stop(530, 0, 180, 205),
  stop(800, 13, 131, 224),
  stop(1100, 54, 89, 212),
  stop(topM, 80, 53, 165)
];
export const gradient = 'linear-gradient(90deg, ' + stops.map(({ at, r, g, b }) => `rgb(${r} ${g} ${b}) ${at * 100}%`).join(', ') + ')';

function ticks(values: number[], scale: number) {
  return values.map((value, i) => ({ label: value + (i === values.length - 1 ? '+' : ''), left: arrivalPosition(value * scale) }));
}
export const heightTicks = {
  metric: ticks([0, lowM, 150, 300, 600, 1000, topM], 1),
  imperial: ticks([0, 150, 500, 1000, 2000, 3200, 4900], METRES_PER_FOOT)
};

const rgba = new Uint8Array((topM + 1) * 4);
for (let m = 0; m <= topM; m++) sampleStops(stops, position(m), rgba, m * 4);
const pixels = new Uint32Array(rgba.buffer);
export const arrivalPixel = (m: number) => pixels[Math.min(topM, Math.round(m))]!;
export function arrivalColour(m: number) {
  const i = Math.min(topM, Math.round(m)) * 4;
  return `rgb(${rgba[i]} ${rgba[i + 1]} ${rgba[i + 2]})`;
}

export function formatClearance(m: number, units: DisplayUnits) {
  const one = baseUnitSystem(units) === 'metric' ? 1 : METRES_PER_FOOT;
  return m > 0 && m < one ? '<' + formatAltitude(one, units) : formatAltitude(m, units);
}
