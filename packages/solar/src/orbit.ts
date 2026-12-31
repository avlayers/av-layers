/** NOAA solar calculator (Meeus), via Windgrams sun.ts pinned in packages/forecast/provenance.json.
 * https://gml.noaa.gov/grad/solcalc/calcdetails.html
 * T counts Julian centuries from J2000. Polynomial terms run from constant to quadratic. */
export const unixEpochJulianDay = 2_440_587.5;
export const j2000JulianDay = 2_451_545;
export const daysPerCentury = 36_525;
export const meanLongitudeDeg = [280.46646, 36_000.76983, 0.0003032] as const;
export const meanAnomalyDeg = [357.52911, 35_999.05029, -0.0001537] as const;
export const eccentricity = [0.016708634, -0.000042037, -0.0000001267] as const;
export const centreFirstHarmonicDeg = [1.914602, -0.004817, -0.000014] as const;
export const centreSecondHarmonicDeg = 0.019993;
export const centreSecondDriftDeg = 0.000101;
export const centreThirdHarmonicDeg = 0.000289;
export const nodeLongitudeDeg = 125.04;
export const nodeDriftDeg = 1934.136;
export const aberrationDeg = 0.00569;
export const longitudeCorrectionDeg = 0.00478;
export const obliquityDeg = 23;
export const obliquityMinutes = 26;
export const obliquitySeconds = 21.448;
export const obliquityDriftSeconds = [46.815, 0.00059, -0.001813] as const;
export const obliquityCorrectionDeg = 0.00256;
export const radiusScaleAu = 1.000001018;
