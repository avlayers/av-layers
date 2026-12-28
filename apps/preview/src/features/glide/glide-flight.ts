import type { CustomLayerInterface, Map, MapSourceDataEvent } from 'maplibre-gl';
import { lonNear, worldY } from '../map/mercator';
import { drawnHeight, exitTerrain, TERRAIN_EXAGGERATION as scale } from '../map/terrain-view';
import type { GlideFlight, lowPoint } from './glide-view';

const id = 'glide-air';

// Reject an interrupted flight, a missing ridge, or a reversal of the arrival warning.
// Heights from the drawn DEM already include exaggeration. The profile stays in MSL.
function agrees(map: Map, { path, arrival }: GlideFlight, shift: number, minimum: number, lowM: number, low: ReturnType<typeof lowPoint>) {
  if (path.length < 2) return false;
  for (let i = 0; i < path.length; i++) {
    const { xy, altitude, ground } = path[i]!;
    const drawn = drawnHeight(map, xy[0]! + shift, xy[1]!);
    if (drawn === undefined) return false;
    const clearance = altitude - ground, visible = altitude - drawn / scale;
    if (!(i ? clearance > 0 && visible > 0 : clearance >= 0 && visible >= 0)) return false;
    if (Math.abs(visible - clearance) > lowM || (path[i] === low && visible >= lowM)) return false;
    if (i === path.length - 1 && (arrival < minimum) !== (visible < minimum)) return false;
  }
  return true;
}

// One instanced strip per pair of samples. The last pair is the vertical drop.
// Screen-space width, with clip depth left intact for ridges in front of the track.
const vertex = `#version 300 es
layout(location=0) in vec3 start;
layout(location=1) in vec3 finish;
uniform mat4 matrix;
uniform vec2 size;
uniform int last;
out float edge;
flat out float drop;
void main() {
  vec4 a = matrix * vec4(start, 1.);
  vec4 b = matrix * vec4(finish, 1.);
  drop = gl_InstanceID == last ? 1. : 0.;
  edge = gl_VertexID % 2 == 0 ? -1. : 1.;
  vec4 p = gl_VertexID < 2 ? a : b;
  vec2 d = (b.xy * a.w - a.xy * b.w) * size;
  vec2 normal = vec2(-d.y, d.x) / max(length(d), 1.e-6);
  p.xy += edge * normal * (7. - 2. * drop) * p.w / size;
  gl_Position = p;
}`;

const fragment = `#version 300 es
precision highp float;
in float edge;
flat in float drop;
out vec4 color;
void main() {
  vec3 ink = mix(vec3(.08,.32,.98), vec3(1.,.46,.06), drop);
  float d = abs(edge);
  color = vec4(mix(ink,vec3(1.),smoothstep(.44,.62,d)),1.) * (1.-smoothstep(.76,1.,d));
}`;

/** Draw the settled inspection on the map's depth buffer. Recheck it only when the path or DEM changes. */
export function glideFlight(map: Map, inspect: () => GlideFlight | null, minimum: () => number, lowM: number, findLow: typeof lowPoint, placePins: () => void) {
  let program: WebGLProgram | null = null, buffer: WebGLBuffer | null = null, vao: WebGLVertexArrayObject | null = null;
  let matrix: WebGLUniformLocation | null, size: WebGLUniformLocation | null, last: WebGLUniformLocation | null;
  const local = new Float32Array(16);
  let uploaded: GlideFlight | null = null, checked: GlideFlight | null = null, visible = false;
  let disposed = false, checkedMinimum = 0;
  const invalidate = () => { checked = null; };
  const loaded = (event: MapSourceDataEvent) => {
    if (event.sourceId !== map.getTerrain()?.source || !event.tile) return;
    invalidate();
    placePins();
  };
  const fail = () => queueMicrotask(() => { if (!disposed) exitTerrain(map); });

  const layer: CustomLayerInterface = {
    id, type: 'custom', renderingMode: '3d',
    onAdd(_, gl) {
      program = gl.createProgram();
      if (!program) return fail();
      for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
        const shader = gl.createShader(type);
        if (!shader) return fail();
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
        gl.deleteShader(shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return fail();
      matrix = gl.getUniformLocation(program, 'matrix');
      size = gl.getUniformLocation(program, 'size');
      last = gl.getUniformLocation(program, 'last');
      vao = gl.createVertexArray();
      buffer = gl.createBuffer();
      if (!vao || !buffer) return fail();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      for (const index of [0, 1]) {
        gl.enableVertexAttribArray(index);
        gl.vertexAttribPointer(index, 3, gl.FLOAT, false, 12, 12 * index);
        gl.vertexAttribDivisor(index, 1);
      }
      gl.bindVertexArray(null);
      map.on('sourcedata', loaded);
      map.on('zoom', invalidate);
      map.on('moveend', invalidate);
    },
    render(gl, { modelViewProjectionMatrix: m }) {
      const flight = inspect();
      if (!flight || !program || !buffer || !vao) return;
      const { path } = flight, origin = path[0]!.xy;
      const lon = lonNear(origin[0]!, map.getCenter().lng);
      if (flight !== checked || minimum() !== checkedMinimum) {
        if (map.isMoving()) return;
        checkedMinimum = minimum();
        visible = agrees(map, flight, lon - origin[0]!, checkedMinimum, lowM, findLow(path));
        checked = flight;
      }
      if (!visible) return;
      const dpr = map.getPixelRatio() || 1;
      const width = gl.drawingBufferWidth / dpr, height = gl.drawingBufferHeight / dpr;
      if (!width || !height) return;

      // MapLibre uses world pixels for x/y and metres for z. Translate at double
      // precision before narrowing to float32, keeping vertices local to launch.
      const world = 512 * 2 ** map.getZoom(), x = (lon + 180) / 360, y = worldY(origin[1]!, 1);
      for (let i = 0; i < 4; i++) {
        local[i] = world * m[i]!;
        local[i + 4] = world * m[i + 4]!;
        local[i + 8] = m[i + 8]!;
        local[i + 12] = world * (x * m[i]! + y * m[i + 4]!) + m[i + 12]!;
      }
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      if (uploaded !== flight) {
        const points = new Float32Array(3 * (path.length + 1));
        for (let i = 0; i <= path.length; i++) {
          const { xy, altitude, ground } = path[Math.min(i, path.length - 1)]!;
          points[i * 3] = (xy[0]! - origin[0]!) / 360;
          points[i * 3 + 1] = worldY(xy[1]!, 1) - y;
          points[i * 3 + 2] = (i < path.length ? altitude : ground) * scale;
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
        uploaded = flight;
      }
      gl.uniformMatrix4fv(matrix, false, local);
      gl.uniform2f(size, width, height);
      gl.uniform1i(last, path.length - 1);
      gl.depthMask(false);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, path.length);
      gl.bindVertexArray(null);
    },
    onRemove(_, gl) {
      disposed = true;
      map.off('sourcedata', loaded);
      map.off('zoom', invalidate);
      map.off('moveend', invalidate);
      gl.deleteProgram(program);
      gl.deleteBuffer(buffer);
      gl.deleteVertexArray(vao);
    }
  };
  map.addLayer(layer);
  return () => { if (map.getLayer(id)) map.removeLayer(id); };
}
