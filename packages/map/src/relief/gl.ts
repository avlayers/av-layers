/** WebGL helpers: matrices, programs, buffers, textures. */
export type Vec3 = readonly [number, number, number];
/** Column-major. */
export type Mat4 = Float32Array;
export const multiply = (a: Mat4, b: Mat4): Mat4 => {
  const out = new Float32Array(16);
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + j]! * b[i * 4 + k]!;
      out[i * 4 + j] = sum;
    }
  return out;
};
/** `aside` moves the middle of the view to the left, in halves of the width. */
export const perspective = (tan: number, aspect: number, near: number, far: number, aside = 0): Mat4 =>
  // prettier-ignore
  new Float32Array([
    1 / (tan * aspect), 0, 0, 0,
    0, 1 / tan, 0, 0,
    aside, 0, (far + near) / (near - far), -1,
    0, 0, (2 * far * near) / (near - far), 0
  ]);
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** Axes of a camera with this yaw and pitch: right, up, and back towards the camera. */
export interface Axes {
  readonly x: Vec3;
  readonly y: Vec3;
  readonly z: Vec3;
}
export function axes(yaw: number, pitch: number): Axes {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const z: Vec3 = [sy * cp, sp, cy * cp];
  const x: Vec3 = [cy, 0, -sy];
  return { x, y: [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]], z };
}
export const viewMatrix = ({ x, y, z }: Axes, eye: Vec3): Mat4 =>
  // prettier-ignore
  new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1
  ]);
/** Closer points are behind the camera, km. */
const NEAREST = 0.02;
/** A point on the screen, -1 to 1 from the centre, and its distance. Null behind the camera. */
export function project(m: Mat4, [x, y, z]: Vec3): Vec3 | null {
  const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
  if (w < NEAREST) return null;
  return [(m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w, (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w, w];
}

interface Sampler {
  readonly texture: WebGLTexture;
  readonly unit: number;
}
/** An array of `vec2`. */
interface Pairs {
  readonly pairs: readonly (readonly [number, number])[];
}
type Uniform = number | readonly number[] | Float32Array | Sampler | Pairs;
export interface Program {
  use(): void;
  set(values: Readonly<Record<string, Uniform>>): void;
  bind(buffer: WebGLBuffer): void;
  free(): void;
}
/** Attributes in their order in the buffer. */
export type Attributes = readonly (readonly [name: string, size: number])[];
interface Source {
  readonly vertex: string;
  readonly fragment: string;
  readonly attributes: Attributes;
}
const HEAD = /* glsl */ `#extension GL_OES_standard_derivatives : enable
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
`;

interface PictureLook {
  /** Seen from far away and at an angle: needs a side of a power of two. */
  readonly far?: boolean;
  /** Has clear parts: its colours are multiplied with their opacity. */
  readonly clear?: boolean;
}
export interface GlContext {
  readonly gl: WebGLRenderingContext;
  program(source: Source): Program;
  buffer(data?: Float32Array): WebGLBuffer;
  fill(buffer: WebGLBuffer, data: Float32Array, often?: boolean): WebGLBuffer;
  index(data: Uint16Array, buffer?: WebGLBuffer): { readonly buffer: WebGLBuffer; readonly count: number };
  texture(): WebGLTexture;
  picture(texture: WebGLTexture, source: TexImageSource, look?: PictureLook): void;
  /** Raw bytes, one or three per cell. */
  cells(texture: WebGLTexture, w: number, h: number, bytes: Uint8Array, three?: boolean): void;
}
function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'Shader');
  return shader;
}
/** Sets a uniform by the length of its value. */
function setUniform(gl: WebGLRenderingContext, place: WebGLUniformLocation | null, value: Uniform): void {
  if (typeof value === 'number') gl.uniform1f(place, value);
  else if ('texture' in value) {
    gl.activeTexture(gl.TEXTURE0 + value.unit);
    gl.bindTexture(gl.TEXTURE_2D, value.texture);
    gl.uniform1i(place, value.unit);
  } else if ('pairs' in value) gl.uniform2fv(place, value.pairs.flat());
  else if (value.length === 16) gl.uniformMatrix4fv(place, false, value as Float32Array);
  else if (value.length === 2) gl.uniform2fv(place, value as number[]);
  else if (value.length === 3) gl.uniform3fv(place, value as number[]);
  else gl.uniform4fv(place, value as number[]);
}
const FLOAT_BYTES = 4;
function programOn(gl: WebGLRenderingContext, { vertex, fragment, attributes }: Source): Program {
  const program = gl.createProgram()!;
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vertex));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, HEAD + fragment));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'Program');
  const at = attributes.map(([name, size]) => ({ place: gl.getAttribLocation(program, name), size }));
  const stride = attributes.reduce((sum, [, size]) => sum + size, 0) * FLOAT_BYTES;
  const places = new Map<string, WebGLUniformLocation | null>();
  const locationOf = (name: string): WebGLUniformLocation | null => {
    if (!places.has(name)) places.set(name, gl.getUniformLocation(program, name));
    return places.get(name)!;
  };
  return {
    use: () => gl.useProgram(program),
    set(values) {
      for (const [name, value] of Object.entries(values)) setUniform(gl, locationOf(name), value);
    },
    bind(buffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      let offset = 0;
      for (const { place, size } of at) {
        if (place >= 0) {
          gl.enableVertexAttribArray(place);
          gl.vertexAttribPointer(place, size, gl.FLOAT, false, stride, offset);
        }
        offset += size * FLOAT_BYTES;
      }
    },
    free() {
      for (const { place } of at) if (place >= 0) gl.disableVertexAttribArray(place);
    }
  };
}

/** Null without WebGL. */
export function createGl(canvas: HTMLCanvasElement): GlContext | null {
  const gl = canvas.getContext('webgl', { antialias: true, alpha: false });
  if (!gl) return null;
  gl.getExtension('OES_standard_derivatives');
  const smooth = gl.getExtension('EXT_texture_filter_anisotropic');
  const wrap = (far: boolean): void => {
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, far ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  };
  /* a texture unit of its own, so an upload leaves the bound textures alone */
  const into = (texture: WebGLTexture): void => {
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, texture);
  };
  const fill = (buffer: WebGLBuffer, data: Float32Array, often = false): WebGLBuffer => {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, often ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    return buffer;
  };
  return {
    gl,
    fill,
    program: source => programOn(gl, source),
    buffer: data => {
      const buffer = gl.createBuffer()!;
      return data ? fill(buffer, data) : buffer;
    },
    index(data, buffer = gl.createBuffer()!) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data, gl.STATIC_DRAW);
      return { buffer, count: data.length };
    },
    texture: () => gl.createTexture()!,
    picture(texture, source, { far = false, clear = false } = {}) {
      into(texture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, clear);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      wrap(far);
      if (!far) return;
      gl.generateMipmap(gl.TEXTURE_2D);
      if (smooth) gl.texParameterf(gl.TEXTURE_2D, smooth.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    },
    cells(texture, w, h, bytes, three = false) {
      into(texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      const format = three ? gl.RGB : gl.LUMINANCE;
      gl.texImage2D(gl.TEXTURE_2D, 0, format, w, h, 0, format, gl.UNSIGNED_BYTE, bytes);
      wrap(false);
    }
  };
}
