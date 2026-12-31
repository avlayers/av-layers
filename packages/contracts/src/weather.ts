/**
 * Weather cues shared by Windgram and Sky. These are display heuristics, including
 * the legacy cloud and wave checks (#143–145, #898) and precipitation symbols (#1536).
 * The readers retain their own missing-data rules and inclusive/exclusive boundaries.
 */
export const WEATHER_DISPLAY = {
  scatteredRhPercent: 83,
  saturatedRhPercent: 94,
  icingMinC: -20,
  glaciatedTopC: -20,
  towerDepthM: 1000,
  towerClimbMps: 1.8,
  shearMpsPerKm: 6,
  waveAscentMps: 0.6,
  subsidenceMps: 0.35,
  rainMinMmH: 0.1,
  heavyMmH: 2.5,
  snowWetBulbC: 0.75,
  sleetWetBulbC: 1.65
} as const;
