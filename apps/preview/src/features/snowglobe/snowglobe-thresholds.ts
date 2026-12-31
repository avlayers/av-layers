/** 3D display rules from #1560 and #1582, shared by the sampler, scene and shaders. */
// Local samples require more interpolated lift support than the basin center and route markers.
export const BASIN_LIFT_MASK = 0.4, LOCAL_LIFT_MASK_MIN = 0.45;
export const MIN_CLIMB_MPS = 0.02;
export const LCL_FLOOR_MSL_M = 40;
// The glide start is relative to terrain. The cloud texture stores absolute altitude.
export const GLIDE_START_MIN_AGL_M = 80;
export const CLIMB_LABEL_MIN_MPS = 0.05;
