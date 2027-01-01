import { METRES_PER_FOOT } from '@av/contracts/units';
import { GLIDE_CLEARANCE_M } from '@av/soaring/glide';
import { ARRIVAL_TOP_M as topM, arrivalAt as position, arrivalRamp, arrivalStops as stops } from '@av/tokens/arrival';

export const lowM = GLIDE_CLEARANCE_M;
export const arrivalPosition = (m: number) => position(m) * 100 + '%';
export const gradient = 'linear-gradient(90deg, ' + stops.map(({ at, r, g, b }) => `rgb(${r} ${g} ${b}) ${at * 100}%`).join(', ') + ')';

function ticks(values: number[], scale: number) {
  return values.map((value, i) => ({ label: value + (i === values.length - 1 ? '+' : ''), left: arrivalPosition(value * scale) }));
}
export const heightTicks = {
  metric: ticks([0, lowM, 150, 300, 600, 1000, topM], 1),
  imperial: ticks([0, 150, 500, 1000, 2000, 3200, 4900], METRES_PER_FOOT)
};

const rgba = arrivalRamp();
const pixels = new Uint32Array(rgba.buffer);
export const arrivalPixel = (m: number) => pixels[Math.min(topM, Math.round(m))]!;
export function arrivalColour(m: number) {
  const i = Math.min(topM, Math.round(m)) * 4;
  return `rgb(${rgba[i]} ${rgba[i + 1]} ${rgba[i + 2]})`;
}

export { formatClearance } from '../../ui/distance';
