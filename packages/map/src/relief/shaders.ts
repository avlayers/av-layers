/** Shaders. Positions are km east, up and south of the centre; `tall` is the exaggeration of heights. */
import { light3d, rgb, slopeLines } from '@av/tokens';
import type { Attributes } from './gl.ts';
import { HIGHEST_M } from './world.ts';

interface Shader {
  readonly vertex: string;
  readonly fragment: string;
  readonly attributes: Attributes;
}

/** Constants in GLSL: shares of red, green and blue, and a colour. */
const vec3 = (shares: readonly number[]): string => `vec3(${shares.map(share => share.toFixed(3)).join(', ')})`;
const color3 = (hex: string): string => vec3(rgb(hex).map(byte => byte / 255));
/** The height of a full byte in the textures. */
const HIGHEST_KM = (HIGHEST_M / 1000).toFixed(1);

/** Greatest number of cloud layers that shade the ground. */
export const MAX_LAYERS = 4;
/** Haze by distance: almost opaque after `far` km. */
const MIST = /* glsl */ `
uniform vec3 eye, air;
uniform float far;
vec3 mist(vec3 color, float way) {
  float share = 1. - exp(-way * way / (far * far));
  return mix(color, air, share * .96);
}`;

/** Land: its picture with the colours of the layer, sunlight with shadows, lines at the important heights, haze below an inversion. */
const ground: Shader = {
  attributes: [
    ['corner', 3],
    ['spot', 2]
  ],
  vertex: /* glsl */ `
attribute vec3 corner;
attribute vec2 spot;
uniform mat4 camera;
varying vec2 at;
varying vec3 place;
void main() {
  gl_Position = camera * vec4(corner, 1.);
  at = spot;
  place = corner;
}`,
  fragment: /* glsl */ `
varying vec2 at;
varying vec3 place;
uniform sampler2D base, light, heights, tint;
uniform vec3 sunlight, skylight, rings;
uniform vec2 lid, tinting, roofs[${MAX_LAYERS}];
uniform float tall, wet;
${MIST}
/* a line on the slope at one height, with a white edge; left out where the slope is too flat */
vec3 ring(vec3 color, float height, float at, vec3 ink, float strength) {
  float pixel = fwidth(height) + 1e-5;
  float off = abs(height - at);
  strength *= 1. - smoothstep(.07, .2, pixel);
  color = mix(color, vec3(1.), (1. - smoothstep(pixel * 1.7, pixel * 3., off)) * strength * .7);
  return mix(color, ink, (1. - smoothstep(pixel * .8, pixel * 1.7, off)) * strength);
}
void main() {
  vec3 lit = texture2D(light, at).rgb;
  float height = place.y / tall;
  float underCloud = 1.;
  for (int i = 0; i < ${MAX_LAYERS}; i++)
    underCloud *= mix(roofs[i].y, 1., smoothstep(roofs[i].x, roofs[i].x + .12, height));
  vec4 over = texture2D(tint, at) * tinting.x;
  vec3 land = texture2D(base, at).rgb;
  land = land * (1. - over.a) + (tinting.y > .5 ? land : vec3(1.)) * over.rgb;
  vec3 color = land * (.66 + .42 * lit.g) * (skylight + sunlight * lit.r * underCloud);
  color = mix(color, color * ${vec3(light3d.wetLand)}, wet);
  vec3 level = texture2D(heights, at).rgb * ${HIGHEST_KM};
  color = ring(color, height, level.b, ${color3(slopeLines.freezing)}, rings.z);
  color = ring(color, height, level.g, ${color3(slopeLines.base)}, rings.y);
  color = ring(color, height, level.r, ${color3(slopeLines.lift)}, rings.x);
  color = mix(color, ${vec3(light3d.lowAir)}, smoothstep(.0, .5, lid.x - height) * lid.y * .5);
  gl_FragColor = vec4(mist(color, length(place - eye)), 1.);
}`
};

/** Flat shapes: a colour for each vertex. */
const flat: Shader = {
  attributes: [
    ['corner', 3],
    ['ink', 4]
  ],
  vertex: /* glsl */ `
attribute vec3 corner;
attribute vec4 ink;
uniform mat4 camera;
varying vec4 color;
varying vec3 place;
void main() {
  gl_Position = camera * vec4(corner, 1.);
  color = ink;
  place = corner;
}`,
  fragment: /* glsl */ `
varying vec4 color;
varying vec3 place;
${MIST}
void main() {
  gl_FragColor = vec4(mist(color.rgb, length(place - eye) * .6), color.a);
}`
};

/** Fog and closed cloud, thinner towards the slopes. */
const sheet: Shader = {
  attributes: [['corner', 3]],
  vertex: /* glsl */ `
attribute vec3 corner;
uniform mat4 camera;
varying vec3 place;
void main() {
  gl_Position = camera * vec4(corner, 1.);
  place = corner;
}`,
  fragment: /* glsl */ `
varying vec3 place;
uniform sampler2D land;
uniform vec3 color;
uniform float tall, reach, alpha, drift, rough;
${MIST}
float random(vec2 p) {
  return fract(sin(dot(p, vec2(12.99, 78.23))) * 43758.5);
}
float noise(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(
    mix(random(cell), random(cell + vec2(1, 0)), f.x),
    mix(random(cell + vec2(0, 1)), random(cell + vec2(1, 1)), f.x),
    f.y);
}
void main() {
  vec2 at = place.xz / reach * .5 + .5;
  float known = step(0., min(min(at.x, at.y), min(1. - at.x, 1. - at.y)));
  float ground = mix(.7, texture2D(land, clamp(at, 0., 1.)).r * ${HIGHEST_KM}, known);
  float height = place.y / tall;
  float wool = noise(place.xz * 1.1 + drift) * .5 + noise(place.xz * 2.7 - drift) * .3 + noise(place.xz * 6.1) * .2;
  float cover = mix(1., smoothstep(.25, .62, wool), rough);
  float seen = alpha * smoothstep(-.02, .16 + .1 * wool, height - ground) * cover;
  gl_FragColor = vec4(mist(color * (.86 + .2 * wool), length(place - eye)), seen);
}`
};

/** Single clouds from the texture. */
const cloud: Shader = {
  attributes: [
    ['corner', 3],
    ['cut', 3]
  ],
  vertex: /* glsl */ `
attribute vec3 corner, cut;
uniform mat4 camera;
varying vec3 at, place;
void main() {
  gl_Position = camera * vec4(corner, 1.);
  at = cut;
  place = corner;
}`,
  fragment: /* glsl */ `
varying vec3 at, place;
uniform sampler2D picture;
uniform vec3 tone;
${MIST}
void main() {
  vec4 color = texture2D(picture, at.xy);
  if (color.a < .02) discard;
  gl_FragColor = vec4(mist(color.rgb / max(color.a, .01) * tone, length(place - eye)), color.a * at.z);
}`
};

/** The sky with the sun. */
const sky: Shader = {
  attributes: [['corner', 2]],
  vertex: /* glsl */ `
attribute vec2 corner;
varying vec2 at;
void main() {
  gl_Position = vec4(corner, .9999, 1.);
  at = corner;
}`,
  fragment: /* glsl */ `
varying vec2 at;
uniform vec3 right, up, back, sun, low, high, glow;
uniform vec2 lens;
void main() {
  vec3 way = normalize(right * at.x * lens.x + up * at.y * lens.y - back);
  vec3 color = mix(low, high, smoothstep(-.02, .5, way.y));
  float toSun = max(dot(way, sun), 0.);
  color += glow * (pow(toSun, 900.) * 1.2 + pow(toSun, 24.) * .28);
  gl_FragColor = vec4(color, 1.);
}`
};

export const SHADERS = { ground, flat, sheet, cloud, sky };
