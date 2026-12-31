/** WebGL2 (`#version 300 es`) shaders for the lazy 3D launch, glide, and route view. */

import { CLIMB_THRESHOLDS } from '@av/contracts/units';
import { GLIDE_CLEARANCE_M } from '@av/soaring/glide';
import { LCL_FLOOR_MSL_M, LOCAL_LIFT_MASK_MIN, MIN_CLIMB_MPS } from './snowglobe-thresholds';

const HORIZON_SKY_GLSL = `
vec3 horizonSkyColor(vec3 dir, vec3 sun, float sunElDeg) {
  float up = clamp(dir.y, -0.45, 1.0);
  float day = smoothstep(-4.0, 26.0, sunElDeg);
  float golden = smoothstep(24.0, 1.0, sunElDeg) * smoothstep(-5.0, 2.0, sunElDeg);
  float mu = max(dot(dir, sun), 0.0);
  vec3 zenith = mix(mix(vec3(0.05, 0.09, 0.19), vec3(0.14, 0.37, 0.73), day), vec3(0.18, 0.33, 0.61), golden * 0.52);
  vec3 horizon = mix(mix(vec3(0.13, 0.19, 0.29), vec3(0.71, 0.84, 0.96), day), vec3(0.96, 0.72, 0.50), golden * 0.68);
  horizon += mix(vec3(0.22, 0.11, 0.04), vec3(0.16, 0.15, 0.12), day) * pow(mu, 4.0) * smoothstep(-3.0, 8.0, sunElDeg);
  vec3 farFoothills = mix(mix(vec3(0.07, 0.10, 0.16), vec3(0.45, 0.58, 0.74), day), vec3(0.56, 0.52, 0.56), golden * 0.38);
  return up >= 0.0 ? mix(horizon, zenith, pow(up, 0.58)) : mix(horizon, farFoothills, smoothstep(0.0, -0.15, up));
}`;

export const SKY_VS = `#version 300 es
out vec2 vNdc;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vNdc = p * 2.0 - 1.0;
  gl_Position = vec4(vNdc, 0.9999, 1.0);
}`;

export const SKY_FS = `#version 300 es
precision highp float;
in vec2 vNdc;
uniform mat4 uInvVP;
uniform vec3 uCamPos, uSunDir;
uniform float uSunElDeg;
out vec4 fragColor;
${HORIZON_SKY_GLSL}
void main() {
  vec4 farP = uInvVP * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(farP.xyz / farP.w - uCamPos), sun = normalize(uSunDir);
  float day = smoothstep(-4.0, 26.0, uSunElDeg), mu = max(dot(dir, sun), 0.0);
  vec3 col = horizonSkyColor(dir, sun, uSunElDeg);
  vec3 sunTint = mix(vec3(1.0, 0.62, 0.32), vec3(1.0, 0.97, 0.90), day);
  float sunAbove = smoothstep(-3.0, 2.0, uSunElDeg) * smoothstep(-0.02, 0.03, dir.y);
  col += sunTint * sunAbove * (pow(mu, 10.0) * 0.13 + pow(mu, 96.0) * 0.34 + smoothstep(0.99935, 0.99985, mu) * 0.85);
  fragColor = vec4(col, 1.0);
}`;

export const TERRAIN_VS = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aElevAo;
uniform mat4 uVP;
out vec3 vWorld, vNormal;
out float vElevM, vAo;
void main() {
  vWorld = aPos; vNormal = aNormal; vElevM = aElevAo.x; vAo = aElevAo.y;
  gl_Position = uVP * vec4(aPos, 1.0);
}`;

export const TERRAIN_FS = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec3 vWorld, vNormal;
in float vElevM, vAo;
uniform float uRadius, uMinElevM, uMaxElevM, uSunElDeg, uSatReady, uShowLift, uShowGlide, uGlideReady;
uniform float uShowClouds, uHasClouds, uCloudMinM, uCloudMaxM, uHoverActive;
uniform vec3 uSunDir, uCamPos;
uniform vec2 uTargetXZ, uHoverXZ;
uniform sampler2D uSatTex, uLiftTex, uGlideTex;
uniform sampler3D uCloudTex;
out vec4 fragColor;
${HORIZON_SKY_GLSL}

vec3 windgramClimbVec(float netClimb) {
  float net = max(0.05, netClimb);
  if (net < ${CLIMB_THRESHOLDS.light.toFixed(2)}) return vec3(0.231, 0.510, 0.769);
  if (net < ${CLIMB_THRESHOLDS.moderate.toFixed(2)}) return vec3(0.243, 0.769, 0.514);
  if (net < ${CLIMB_THRESHOLDS.good.toFixed(2)}) return vec3(0.949, 0.757, 0.180);
  if (net < ${CLIMB_THRESHOLDS.strong.toFixed(2)}) return vec3(0.961, 0.510, 0.125);
  if (net < ${CLIMB_THRESHOLDS.booming.toFixed(2)}) return vec3(0.898, 0.282, 0.302);
  return vec3(0.725, 0.110, 0.361);
}

vec3 reliefAlbedo(float elevM, float slope) {
  float t = clamp((elevM - uMinElevM) / max(250.0, uMaxElevM - uMinElevM), 0.0, 1.0);
  vec3 c = mix(vec3(0.22, 0.34, 0.21), vec3(0.35, 0.44, 0.27), smoothstep(0.0, 0.38, t));
  c = mix(c, vec3(0.49, 0.47, 0.44), smoothstep(0.30, 0.74, t + slope * 0.30));
  return mix(c, vec3(0.90, 0.93, 0.96), smoothstep(0.76, 0.95, t - slope * 0.14));
}

float cloudShadowAt(vec3 worldPos, float elevM) {
  if (uShowClouds < 0.5 || uHasClouds < 0.5 || uSunDir.y <= 0.06) return 1.0;
  vec3 sun = normalize(uSunDir);
  float occ = 0.0;
  for (int i = 1; i <= 6; i++) {
    float distM = float(i) * 410.0, sampleAltM = elevM + sun.y * distM;
    if (sampleAltM < uCloudMinM || sampleAltM > uCloudMaxM) continue;
    vec3 uvw = vec3(
      (worldPos.x + sun.x * distM) / (2.0 * uRadius) + 0.5,
      (-worldPos.z - sun.z * distM) / (2.0 * uRadius) + 0.5,
      (sampleAltM - uCloudMinM) / max(100.0, uCloudMaxM - uCloudMinM)
    );
    if (all(greaterThanEqual(uvw, vec3(0.0))) && all(lessThanEqual(uvw, vec3(1.0)))) {
      vec2 cg = texture(uCloudTex, uvw).rg;
      occ += cg.r * (cg.g > 0.84 ? 0.10 : 0.46);
    }
  }
  return clamp(1.0 - occ, 0.32, 1.0);
}

void main() {
  float r = length(vWorld.xz);
  if (r > uRadius) discard;

  vec2 uv = vec2(vWorld.x / (2.0 * uRadius) + 0.5, -vWorld.z / (2.0 * uRadius) + 0.5);
  vec3 N = normalize(vNormal), sun = normalize(uSunDir), toFrag = vWorld - uCamPos;
  float camDistM = length(toFrag);
  vec3 viewRay = toFrag / max(camDistM, 1.0);

  float slope = 1.0 - clamp(N.y, 0.0, 1.0);
  vec3 baseCol = reliefAlbedo(vElevM, slope);
  float waterMask = 0.0;
  if (uSatReady > 0.5) {
    vec3 sat = texture(uSatTex, uv).rgb;
    float satLuma = dot(sat, vec3(0.299, 0.587, 0.114));
    vec3 lifted = pow(max(sat, vec3(0.0)), vec3(0.88)) * 1.10;
    lifted = mix(vec3(dot(lifted, vec3(0.299, 0.587, 0.114))), lifted, 1.14);
    baseCol = mix(baseCol, clamp(lifted, 0.0, 1.0), uSatReady);
    waterMask = smoothstep(0.022, 0.004, slope)
      * smoothstep(0.008, 0.045, (sat.b - sat.r) + (sat.g - sat.r) * 0.35)
      * (1.0 - smoothstep(0.32, 0.55, satLuma));
  }

  float daylight = smoothstep(-0.08, 0.16, sun.y);
  float ndl = max(dot(N, sun), 0.0) * daylight;
  float shadow = cloudShadowAt(vWorld, vElevM);
  float skyFill = (mix(0.24, 0.44, daylight) + 0.18 * N.y) * vAo;
  vec3 sunCol = mix(vec3(1.06, 1.02, 0.96), vec3(1.14, 0.86, 0.62), smoothstep(0.42, 0.05, sun.y));
  vec3 lit = baseCol * (vec3(0.66, 0.80, 0.99) * skyFill + vec3(0.88, 0.78, 0.64) * ((1.0 - N.y) * 0.14 * daylight) + sunCol * ndl * 0.94 * shadow);

  if (waterMask > 0.02) {
    vec3 refl = reflect(viewRay, N);
    float fres = 0.04 + 0.42 * pow(1.0 - max(dot(-viewRay, N), 0.0), 4.0);
    float spec = pow(max(dot(refl, sun), 0.0), 140.0) * shadow * daylight;
    lit = mix(lit, horizonSkyColor(vec3(refl.x, abs(refl.y) * 0.45 + 0.05, refl.z), sun, uSunElDeg), waterMask * fres * 0.65);
    lit += sunCol * spec * waterMask * 0.65;
  }

  if (uShowLift > 0.5) {
    vec4 liftCell = texture(uLiftTex, uv);
    if (liftCell.g > ${LOCAL_LIFT_MASK_MIN.toFixed(2)} && liftCell.b > ${MIN_CLIMB_MPS.toFixed(2)}) {
      float diffM = vElevM - liftCell.r, luma = dot(lit, vec3(0.299, 0.587, 0.114));
      lit = mix(lit, mix(vec3(luma), vec3(0.44, 0.54, 0.68), 0.22), smoothstep(0.0, 130.0, diffM) * 0.22);
      float shoreCore = 1.0 - smoothstep(0.0, max(fwidth(diffM), 2.4) * 1.25, abs(diffM));
      lit = mix(lit, windgramClimbVec(liftCell.b), shoreCore * 0.72);
    }
  }

  if (uShowGlide > 0.5 && uGlideReady > 0.5) {
    float glideM = texture(uGlideTex, uv).r, fwG = max(fwidth(glideM), 1.6);
    lit *= mix(1.0, 0.89, 1.0 - smoothstep(-fwG * 1.4, fwG * 0.6, glideM));
    if (glideM > -fwG * 3.0) {
      vec3 ringTint = mix(vec3(0.99, 0.64, 0.14), vec3(0.14, 0.94, 0.68), smoothstep(8.0, 58.0, max(glideM, 0.0)));
      lit = mix(lit, ringTint, smoothstep(-fwG, 0.0, glideM) * exp(-max(glideM, 0.0) / 145.0) * 0.24);
      lit = mix(lit, vec3(0.02, 0.12, 0.11), (1.0 - smoothstep(fwG * 1.25, fwG * 2.65, abs(glideM))) * 0.58);
      lit = mix(lit, vec3(0.16, 0.96, 0.72), (1.0 - smoothstep(0.0, fwG * 1.55, abs(glideM))) * 0.94);
      lit = mix(lit, vec3(0.86, 1.0, 0.95), (1.0 - smoothstep(0.0, fwG * 0.65, abs(glideM))) * 0.62);
    }
  }

  if (uHoverActive > 0.5) {
    vec2 hd = vWorld.xz - uHoverXZ;
    float hr = length(hd), distFromLaunch = length(uHoverXZ - uTargetXZ);
    if (hr < 260.0 && distFromLaunch > 120.0) {
      vec3 hoverCol = vec3(0.98, 0.49, 0.12);
      bool isArrivalPin = false;
      if (uShowGlide > 0.5 && uGlideReady > 0.5 && distFromLaunch > 200.0) {
        float hGlideM = texture(uGlideTex, vec2(uHoverXZ.x / (2.0 * uRadius) + 0.5, -uHoverXZ.y / (2.0 * uRadius) + 0.5)).r;
        if (hGlideM >= 0.0) {
          isArrivalPin = true;
          hoverCol = hGlideM < ${GLIDE_CLEARANCE_M.toFixed(1)} ? vec3(0.99, 0.68, 0.16) : vec3(0.18, 0.96, 0.74);
        }
      }
      float fwH = max(fwidth(hr), 2.8), hMask = 0.0;
      if (isArrivalPin) {
        float hRing = 1.0 - smoothstep(0.0, fwH * 1.5, abs(hr - 132.0));
        float crossX = (1.0 - smoothstep(0.0, fwH * 1.2, abs(hd.x))) * (1.0 - smoothstep(75.0, 92.0, abs(hd.y)));
        float crossZ = (1.0 - smoothstep(0.0, fwH * 1.2, abs(hd.y))) * (1.0 - smoothstep(75.0, 92.0, abs(hd.x)));
        hMask = clamp(hRing * 0.90 + max(crossX, crossZ) * 0.82, 0.0, 1.0);
      } else {
        float hRing = (1.0 - smoothstep(0.0, fwH * 1.5, abs(hr - 135.0))) * smoothstep(-0.1, 0.2, sin(atan(hd.y, hd.x) * 6.0));
        hMask = clamp(hRing * 0.86 + (1.0 - smoothstep(10.0, 22.0, hr)) * 0.68, 0.0, 1.0);
      }
      lit = mix(lit, hoverCol, hMask);
    }
  }

  float tr = length(vWorld.xz - uTargetXZ);
  if (tr < 260.0) {
    float fwT = max(fwidth(tr), 2.8), dr = abs(tr - 175.0);
    float outerCase = 1.0 - smoothstep(fwT * 1.5, fwT * 3.0, dr), markerBand = 1.0 - smoothstep(0.0, fwT * 1.65, dr);
    float innerHalo = 1.0 - smoothstep(0.0, fwT * 0.65, dr);
    lit = mix(lit, vec3(0.06, 0.09, 0.16), max(outerCase, 1.0 - smoothstep(20.0, 34.0, tr)) * 0.68);
    lit = mix(lit, vec3(0.98, 0.45, 0.09), clamp(markerBand * 0.96 + (1.0 - smoothstep(12.0, 23.0, tr)) * 0.94, 0.0, 1.0));
    lit = mix(lit, vec3(1.0, 0.97, 0.92), innerHalo * 0.65);
  }

  float valleyDepth = 1.0 - clamp((vElevM - uMinElevM) / max(300.0, uMaxElevM - uMinElevM), 0.0, 1.0);
  float distFog = (1.0 - exp(-camDistM * 0.000042)) * (0.72 + 0.36 * valleyDepth);
  float totalHaze = clamp(max(distFog * 0.68, pow(smoothstep(uRadius * 0.60, uRadius * 0.996, r), 1.28)), 0.0, 1.0);
  fragColor = vec4(mix(lit, horizonSkyColor(viewRay, sun, uSunElDeg), totalHaze), 1.0);
}`;

export const LINE_VS = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aColor;
uniform mat4 uVP;
out vec4 vColor;
void main() { vColor = aColor; gl_Position = uVP * vec4(aPos, 1.0); }`;

export const LINE_FS = `#version 300 es
precision mediump float;
in vec4 vColor;
out vec4 fragColor;
void main() { fragColor = vColor; }`;

export const THERMAL_VS = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aColor;
layout(location = 3) in vec3 aMeta;
uniform mat4 uVP;
out vec3 vWorld, vNormal, vColor, vMeta;
void main() {
  vWorld = aPos; vNormal = aNormal; vColor = aColor; vMeta = aMeta;
  gl_Position = uVP * vec4(aPos, 1.0);
}`;

export const THERMAL_FS = `#version 300 es
precision highp float;
in vec3 vWorld, vNormal, vColor, vMeta;
uniform vec3 uCamPos;
uniform float uTimeSec, uRadius;
out vec4 fragColor;
void main() {
  float ndv = clamp(dot(normalize(vNormal), normalize(uCamPos - vWorld)), 0.0, 1.0);
  float h = vMeta.x, endFeather = smoothstep(0.0, 0.045, h) * (1.0 - 0.30 * smoothstep(0.90, 1.0, h));
  float liftPulse = pow(0.5 + 0.5 * sin(h * 17.0 - uTimeSec * vMeta.z), 5.5);
  float alpha = vMeta.y * pow(ndv, 1.65) * endFeather * (0.76 + 0.40 * liftPulse) * smoothstep(uRadius * 0.92, uRadius * 0.54, length(vWorld.xz));
  if (alpha < 0.004) discard;
  vec3 col = mix(vColor, min(vec3(1.0), vColor * 1.30 + 0.20), liftPulse * 0.58 + pow(ndv, 3.5) * 0.18);
  fragColor = vec4(col, clamp(alpha, 0.0, 0.93));
}`;

export const STREAM_VS = `#version 300 es
layout(location = 0) in vec3 aPrev;
layout(location = 1) in vec3 aCurr;
layout(location = 2) in vec3 aColor;
layout(location = 3) in vec3 aMeta;
uniform mat4 uVP;
uniform vec2 uViewportCss;
uniform vec3 uCamPos;
uniform float uRadius;
out vec3 vColor;
out float vSideNorm, vAlpha;
void main() {
  if (aMeta.z <= 0.002) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vAlpha = 0.0; vSideNorm = 0.0; vColor = vec3(1.0); return; }
  vec3 segVec = aCurr - aPrev, midWorld = mix(aPrev, aCurr, 0.5);
  float segLen3 = length(segVec);
  vec3 segDir = segLen3 > 0.1 ? segVec / segLen3 : vec3(1.0, 0.0, 0.0);
  float effAlpha = aMeta.z * smoothstep(0.18, 0.54, length(cross(segDir, normalize(midWorld - uCamPos)))) * smoothstep(uRadius * 0.94, uRadius * 0.56, length(midWorld.xz));
  if (effAlpha <= 0.003) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vAlpha = 0.0; vSideNorm = 0.0; vColor = vec3(1.0); return; }
  vec4 c0 = uVP * vec4(aPrev, 1.0), c1 = uVP * vec4(aCurr, 1.0);
  if (c0.w <= 0.1 || c1.w <= 0.1) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vAlpha = 0.0; vSideNorm = 0.0; vColor = vec3(1.0); return; }
  vec2 d = ((c1.xy / c1.w) - (c0.xy / c0.w)) * 0.5 * uViewportCss;
  float len = length(d);
  vec2 dir = len > 0.04 ? d / len : vec2(1.0, 0.0);
  vec4 baseClip = mix(c0, c1, aMeta.x);
  vec2 offsetNdc = (vec2(-dir.y, dir.x) * (aMeta.y * 1.45)) / (0.5 * max(uViewportCss, vec2(1.0)));
  gl_Position = vec4(baseClip.xy + offsetNdc * baseClip.w, baseClip.z, baseClip.w);
  vColor = aColor; vSideNorm = aMeta.y; vAlpha = effAlpha * smoothstep(0.8, 3.8, len);
}`;

export const STREAM_FS = `#version 300 es
precision highp float;
in vec3 vColor;
in float vSideNorm, vAlpha;
out vec4 fragColor;
void main() {
  if (vAlpha <= 0.003) discard;
  float d = abs(vSideNorm), outA = vAlpha * exp(-d * d * 3.1) * (1.0 - smoothstep(0.72, 1.0, d));
  if (outA <= 0.003) discard;
  fragColor = vec4(vColor, outA);
}`;

export const CLOUD_FS = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 vNdc;
uniform mat4 uInvVP;
uniform vec3 uCamPos, uSunDir;
uniform float uSunElDeg, uRadius, uRefElevM, uExag, uShowClouds, uHasClouds, uCloudMinM, uCloudMaxM, uLclM, uCloudOnLaunch;
uniform int uSteps;
uniform sampler3D uCloudTex;
uniform sampler2D uTerrainTex, uLiftTex;
out vec4 fragColor;
${HORIZON_SKY_GLSL}

bool intersectCloudCylinder(vec3 ro, vec3 rd, float R, float yMin, float yMax, out float t0, out float t1) {
  float a = dot(rd.xz, rd.xz), tc0 = 0.0, tc1 = 1e9;
  if (a > 1e-6) {
    float b = dot(ro.xz, rd.xz), c = dot(ro.xz, ro.xz) - R * R, h = b * b - a * c;
    if (h < 0.0) return false;
    float s = sqrt(h);
    tc0 = (-b - s) / a; tc1 = (-b + s) / a;
  } else if (dot(ro.xz, ro.xz) > R * R) return false;
  float ty0 = -1e9, ty1 = 1e9;
  if (abs(rd.y) > 1e-5) {
    float ya = (yMin - ro.y) / rd.y, yb = (yMax - ro.y) / rd.y;
    ty0 = min(ya, yb); ty1 = max(ya, yb);
  } else if (ro.y < yMin || ro.y > yMax) return false;
  t0 = max(0.0, max(tc0, ty0)); t1 = min(tc1, ty1);
  return t1 > t0;
}

float hash31(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash31(i), hash31(i + vec3(1, 0, 0)), f.x), mix(hash31(i + vec3(0, 1, 0)), hash31(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash31(i + vec3(0, 0, 1)), hash31(i + vec3(1, 0, 1)), f.x), mix(hash31(i + vec3(0, 1, 1)), hash31(i + vec3(1, 1, 1)), f.x), f.y),
    f.z
  );
}

float cauliflowerDetail(vec3 worldPos) {
  vec3 p = worldPos * 0.0019;
  return noise3(p) * 0.62 + noise3(p * 2.05 + 7.1) * 0.29 + noise3(p * 3.8 + 3.7) * 0.09;
}

vec2 sampleCloudField(vec3 worldPos) {
  float r = length(worldPos.xz);
  if (r > uRadius * 0.94) return vec2(0.0);
  float altM = worldPos.y / uExag + uRefElevM;
  if (altM < uCloudMinM || altM > uCloudMaxM) return vec2(0.0);
  vec2 uv = vec2(worldPos.x / (2.0 * uRadius) + 0.5, -worldPos.z / (2.0 * uRadius) + 0.5);
  float terrM = texture(uTerrainTex, uv).r;
  if (altM <= terrM + 4.0) return vec2(0.0);
  vec2 cg = texture(uCloudTex, vec3(uv, (altM - uCloudMinM) / max(100.0, uCloudMaxM - uCloudMinM))).rg;
  if (cg.r <= 0.012) return vec2(0.0);

  float lclMsl = texture(uLiftTex, uv).a, cuBaseClip = 1.0;
  if (cg.g > 0.25 && cg.g < 0.60 && lclMsl > ${LCL_FLOOR_MSL_M.toFixed(1)}) {
    if (altM < lclMsl - 8.0) return vec2(0.0);
    cuBaseClip = smoothstep(lclMsl - 8.0, lclMsl + 18.0, altM);
  }

  float erodeStrength = cg.g < 0.20 ? 0.05 : (cg.g > 0.84 ? 0.34 : 0.32);
  float eroded = smoothstep(0.04, 0.82, cg.r - (1.0 - cauliflowerDetail(worldPos)) * erodeStrength);
  eroded *= eroded * (3.0 - 2.0 * eroded) * cuBaseClip;
  return vec2(eroded * smoothstep(4.0, 36.0, altM - terrM) * smoothstep(0.94, 0.62, r / uRadius), cg.g);
}

void main() {
  if (uShowClouds < 0.5 || uHasClouds < 0.5) discard;
  vec4 farP = uInvVP * vec4(vNdc, 1.0, 1.0);
  vec3 rd = normalize(farP.xyz / farP.w - uCamPos), ro = uCamPos;
  float ty0, ty1;
  if (!intersectCloudCylinder(ro, rd, uRadius * 0.95, (uCloudMinM - uRefElevM) * uExag, (uCloudMaxM - uRefElevM) * uExag, ty0, ty1)) discard;
  vec3 sun = normalize(uSunDir), accumCol = vec3(0.0);
  float trans = 1.0;

  if (ty1 > ty0) {
    float maxReach = min(ty1, ty0 + 18500.0);
    float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float t = ty0 + jitter * 44.0;
    vec3 skyHazeCol = horizonSkyColor(vec3(rd.x, max(rd.y, 0.0), rd.z), sun, uSunElDeg);

    float cosTheta = dot(rd, sun);
    float forwardMie = pow(max(cosTheta, 0.0), 6.0) * 0.85 + pow(max(cosTheta, 0.0), 24.0) * 0.65;
    float phase = 0.55 + 0.20 * max(-cosTheta, 0.0) + forwardMie;

    float sunWarm = smoothstep(0.38, 0.04, sun.y), dayScale = smoothstep(-0.10, 0.14, sun.y), dawnLift = smoothstep(-0.08, 0.04, sun.y);
    vec3 sunLitTop = mix(vec3(0.45, 0.52, 0.64), mix(vec3(1.06, 1.05, 1.05), vec3(1.08, 0.90, 0.74), sunWarm * 0.75), dayScale);
    vec3 cuBaseShade = mix(vec3(0.18, 0.22, 0.31), mix(vec3(0.34, 0.42, 0.55), vec3(0.36, 0.40, 0.52), sunWarm), dayScale);
    vec3 cuFlatBelly = mix(vec3(0.15, 0.19, 0.27), mix(vec3(0.26, 0.34, 0.47), vec3(0.29, 0.33, 0.45), sunWarm), dayScale);
    vec3 odBaseShade = mix(vec3(0.14, 0.18, 0.26), vec3(0.23, 0.30, 0.42), dayScale);
    vec3 fogTopCol = mix(vec3(0.48, 0.55, 0.66), mix(vec3(0.96, 0.98, 1.02), vec3(0.98, 0.91, 0.84), sunWarm * 0.45), dawnLift);
    vec3 fogBellyCol = mix(vec3(0.30, 0.36, 0.46), vec3(0.68, 0.76, 0.86), dawnLift);

    for (int i = 0; i < 140; i++) {
      if (i >= uSteps || t > maxReach || trans < 0.022) break;
      float dt = mix(38.0, 155.0, float(i) / float(max(uSteps, 1)));
      vec3 pos = ro + rd * t;
      vec2 uv = vec2(pos.x / (2.0 * uRadius) + 0.5, -pos.z / (2.0 * uRadius) + 0.5);
      if (all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)))) {
        if (pos.y < (texture(uTerrainTex, uv).r - uRefElevM) * uExag) break;
      }

      vec2 cg = sampleCloudField(pos);
      float d = cg.x * (uCloudOnLaunch > 0.5 ? smoothstep(110.0, 460.0, t) : smoothstep(850.0, 2100.0, t));
      if (d > 0.010) {
        float regime = cg.y, altM = pos.y / uExag + uRefElevM;
        float altFrac = clamp((altM - uCloudMinM) / max(150.0, uCloudMaxM - uCloudMinM), 0.0, 1.0);
        vec3 sampleCol; float extCoeff;
        if (regime < 0.20) {
          float upperOcc = sampleCloudField(pos + vec3(0.0, 95.0, 0.0)).x + sampleCloudField(pos + vec3(0.0, 210.0, 0.0)).x;
          sampleCol = mix(fogBellyCol, fogTopCol, clamp(exp(-upperOcc * 0.85) * 0.88 + forwardMie * 0.18, 0.0, 1.05));
          extCoeff = 0.020;
        } else if (regime > 0.84) {
          float iceLit = exp(-sampleCloudField(pos + sun * 220.0).x * 0.4);
          sampleCol = mix(vec3(0.76, 0.84, 0.95) * dawnLift, sunLitTop, clamp(iceLit * 0.75 + forwardMie * 0.35, 0.0, 1.08));
          extCoeff = 0.0032;
        } else {
          float shadowAcc = sampleCloudField(pos + sun * 130.0).x * 0.85 + sampleCloudField(pos + sun * 310.0).x
            + sampleCloudField(pos + sun * 640.0).x * 1.05 + sampleCloudField(pos + sun * 1100.0).x * 0.95;
          float directLight = clamp(exp(-shadowAcc * 1.35) * (1.0 - 0.45 * exp(-d * 3.4)) * phase, 0.0, 1.35);
          float texLclM = texture(uLiftTex, uv).a, effLclM = texLclM > ${LCL_FLOOR_MSL_M.toFixed(1)} ? texLclM : uLclM;
          float flatBellyMask = effLclM > 60.0 ? (1.0 - smoothstep(14.0, 175.0, altM - effLclM)) : 0.0;
          vec3 darkBelly = regime > 0.52 ? odBaseShade : mix(cuBaseShade, cuFlatBelly, flatBellyMask);
          sampleCol = mix(darkBelly, sunLitTop, clamp(directLight * (0.90 - flatBellyMask * 0.42) + altFrac * 0.22, 0.0, 1.08));
          extCoeff = 0.0135;
        }
        sampleCol = mix(sampleCol, skyHazeCol, smoothstep(uRadius * 0.54, uRadius * 0.93, length(pos.xz)) * 0.58);
        float stepTrans = exp(-d * extCoeff * dt);
        accumCol += trans * (1.0 - stepTrans) * sampleCol;
        trans *= stepTrans;
      }
      t += dt;
    }
  }

  float cloudAlpha = 1.0 - trans;
  if (cloudAlpha < 0.008) discard;
  fragColor = vec4(accumCol / max(cloudAlpha, 1e-4), cloudAlpha);
}`;
