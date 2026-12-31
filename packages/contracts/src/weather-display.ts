/**
 * Weather cues shared by Windgram and Sky. These are display heuristics, including
 * the legacy cloud and wave checks (#143–145, #898) and precipitation symbols (#1536).
 * The readers retain their own missing-data rules and inclusive/exclusive boundaries.
 */
export const scatteredRhPercent = 83;
export const saturatedRhPercent = 94;
export const icingMinC = -20;
export const glaciatedTopC = -20;
export const towerDepthM = 1000;
export const towerClimbMps = 1.8;
export const shearMpsPerKm = 6;
export const waveAscentMps = 0.6;
export const subsidenceMps = 0.35;
export const rainMinMmH = 0.1;
export const heavyMmH = 2.5;
export const snowWetBulbC = 0.75;
export const sleetWetBulbC = 1.65;
