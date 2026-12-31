/** Wind compared with the limits of a pilot. The host has the limits; the pictures get only the result. */

/** The strain of a wind, m/s: from 1 it is a care, from 2 it is a no. */
export type Strain = (speed: number) => number;
export const verdictOf = (strain: number): 'ok' | 'care' | 'no' => {
  if (strain < 1) return 'ok';
  return strain < 2 ? 'care' : 'no';
};
