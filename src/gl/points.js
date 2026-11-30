// "Atom" renderer: each object is a soft, additively glowing point with a FIXED size in pixels —
// zooming in does not make atoms fatter; instead a larger share of the array is drawn (LOD prefix).
// Static layers read their height from the terrain texture (u_ground).
import { compile } from './util.js';

const VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 a_pos;
layout(location=1) in vec4 a_col;
layout(location=2) in float a_size;
layout(location=3) in float a_phase;
uniform mat4 u_vp;
uniform float u_time;
uniform float u_alpha;
uniform float u_sizeMul;
uniform vec4 u_anim;       // x: mode, y: amplitude, z: speed
uniform float u_dpr;
uniform float u_refW;      // camera distance at which points are exactly a_size px
uniform float u_px;        // px per km at distance 1 (world-size mode)
uniform float u_world;     // 1 = a_size is in km (light domes), 0 = pixels
uniform float u_ground;    // 1 = z = terrain + a_pos.z
uniform sampler2D u_height;
uniform vec4 u_hInfo;      // x0, y0, 1/width_km, 1/height_km
uniform float u_relief;
out vec4 v_col;

float hash(float n) { return fract(sin(n) * 43758.5453123); }

void main() {
  vec3 p = a_pos;
  if (u_ground > 0.5) p.z = texture(u_height, (p.xy - u_hInfo.xy) * u_hInfo.zw).r * u_relief + a_pos.z;
  float k = 1.0;
  int mode = int(u_anim.x + 0.5);
  float t = u_time;
  if (mode == 0) {
    k = 1.0 + u_anim.y * sin(t * u_anim.z + a_phase * 6.2831);
  } else if (mode == 3) {
    // lights: subtle twinkle + rare flares
    float h = hash(a_phase * 91.7);
    k = 1.0 + u_anim.y * sin(t * (0.6 + h * 2.3) + a_phase * 40.0);
    k += step(0.997, hash(floor(t * 1.5 + h * 50.0) + a_phase * 13.0)) * 1.2;
  }
  vec4 clip = u_vp * vec4(p, 1.0);
  float w = max(clip.w, 0.001);
  float px, energy = 1.0;
  if (u_world > 0.5) {
    float sz = a_size * u_px / w;
    px = clamp(sz, 1.0 * u_dpr, 512.0);
    if (sz < px) energy = sz / px;
  } else {
    // near-constant size; closer points slightly larger for a sense of depth
    px = a_size * u_sizeMul * u_dpr * clamp(pow(u_refW / w, 0.35), 0.65, 1.6);
    px = max(px, 1.0);
  }
  gl_PointSize = px;
  gl_Position = clip;
  v_col = vec4(a_col.rgb, a_col.a * max(k, 0.0) * u_alpha * energy);
}`;

const FS = `#version 300 es
precision highp float;
in vec4 v_col;
uniform float u_hard;
out vec4 o;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(c, c);
  if (r2 > 1.0) discard;
  float core = 1.0 - smoothstep(0.1, 1.0, r2);
  float glow = exp(-r2 * 4.0);
  o = vec4(v_col.rgb * v_col.a * mix(glow, core, u_hard), 0.0);
}`;

export const STRIDE = 9; // x y z r g b a size phase

export class PointRenderer {
  constructor(gl) {
    this.gl = gl;
    this.prog = compile(gl, VS, FS, 'points');
  }

  begin(frame) {
    const { gl } = this;
    const u = this.prog.uniforms;
    gl.useProgram(this.prog.program);
    gl.uniformMatrix4fv(u.u_vp, false, frame.viewProj);
    gl.uniform1f(u.u_time, frame.time);
    gl.uniform1f(u.u_px, frame.pxPerUnit);
    gl.uniform1f(u.u_dpr, frame.dpr);
    gl.uniform1f(u.u_refW, frame.refW);
    gl.uniform1f(u.u_relief, frame.relief);
    gl.uniform4fv(u.u_hInfo, frame.terrain.info);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, frame.terrain.tex);
    gl.uniform1i(u.u_height, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.disable(gl.DEPTH_TEST);
  }

  // opts.count — how many points to draw from the start (LOD prefix)
  draw(layer, opts = {}) {
    const n = Math.min(layer.count, opts.count ?? layer.count);
    if (n <= 0) return;
    const { gl } = this;
    const u = this.prog.uniforms;
    gl.uniform1f(u.u_alpha, opts.alpha ?? 1);
    gl.uniform1f(u.u_sizeMul, opts.sizeMul ?? 1);
    gl.uniform1f(u.u_hard, opts.hard ?? 0.55);
    gl.uniform1f(u.u_world, opts.world ? 1 : 0);
    gl.uniform1f(u.u_ground, opts.ground ? 1 : 0);
    const a = opts.anim ?? [0, 0, 0, 0];
    gl.uniform4f(u.u_anim, a[0], a[1], a[2], a[3]);
    gl.bindVertexArray(layer.vao);
    gl.drawArrays(gl.POINTS, 0, n);
    gl.bindVertexArray(null);
  }
}

export class PointLayer {
  constructor(gl, capacity, dynamic = false) {
    this.gl = gl;
    this.capacity = capacity;
    this.data = new Float32Array(capacity * STRIDE);
    this.count = 0;
    this.vao = gl.createVertexArray();
    this.vbo = gl.createBuffer();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    const B = STRIDE * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, B, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, B, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, B, 28);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, B, 32);
    gl.bindVertexArray(null);
    this.dynamic = dynamic;
  }

  reset() { this.count = 0; }

  push(x, y, z, r, g, b, a, size, phase = 0) {
    if (this.count >= this.capacity) return false;
    const o = this.count * STRIDE;
    const d = this.data;
    d[o] = x; d[o + 1] = y; d[o + 2] = z;
    d[o + 3] = r; d[o + 4] = g; d[o + 5] = b; d[o + 6] = a;
    d[o + 7] = size; d[o + 8] = phase;
    this.count++;
    return true;
  }

  upload() {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, this.count * STRIDE);
    if (!this.dynamic) this.data = null; // static layers no longer need the CPU copy
  }
}

// Terrain texture (R16F, km) shared by all shaders
export function terrainTexture(gl, terrain) {
  const { nx, ny, grid, x0, y0, step } = terrain;
  const f = new Float32Array(nx * ny);
  for (let i = 0; i < f.length; i++) f[i] = grid[i] / 1000;
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, nx, ny, 0, gl.RED, gl.FLOAT, f);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  // texel centers: grid point i lies at x0 + i·step  ->  uv = (x - (x0 - step/2)) / (nx·step)
  const info = new Float32Array([x0 - step / 2, y0 - step / 2, 1 / (nx * step), 1 / (ny * step)]);
  return { tex, info };
}
