/** Wind beside what a pilot allows. The host knows the limits; pictures only show on which side of them a wind is. */

/** A wind at a height, m and m/s: from 1 on it asks for care, from 2 on it is too much. */
export type Strain = (z: number, speed: number) => number;
export const verdictOf = (strain: number): 'ok' | 'care' | 'no' => {
  if (strain < 1) return 'ok';
  return strain < 2 ? 'care' : 'no';
};
